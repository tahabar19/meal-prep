"""Branche (ou coupe) les emails de l'appli : code de confirmation à l'inscription, code du mot de passe oublié (25/12/2026).

    python3 outils/brancher_emails.py             demande l'adresse Gmail et son « mot de passe d'application », vérifie
                                                  qu'ils marchent, les donne à Supabase, s'envoie deux emails
                                                  d'essai, puis allume les emails s'ils sont bien partis
    python3 outils/brancher_emails.py --modeles   seulement le texte des emails (après une retouche ci-dessous ;
                                                  Supabase le refuse tant qu'aucun expéditeur n'est branché)
    python3 outils/brancher_emails.py --etat      dit ce qui est en place, sans rien changer
    python3 outils/brancher_emails.py --couper    éteint les emails : l'inscription redevient immédiate, sans code

Le mot de passe d'application se crée sur https://myaccount.google.com/apppasswords (validation en deux étapes active).
Il est gardé dans ~/.config/meal-prep/smtp.json, lisible par toi seul, et chez Supabase ; jamais dans le dépôt."""
import getpass, json, os, pathlib, secrets, smtplib, ssl, sys, time, urllib.error, urllib.request

import sb

CFG = pathlib.Path.home() / ".config"
JETON = (CFG / "supabase-token").read_text().strip()
REF = json.loads((CFG / "meal-prep/project.json").read_text())["ref"]
SMTP = CFG / "meal-prep/smtp.json"
HOTE, PORT = "smtp.gmail.com", 465

# Le texte des emails, dans la langue choisie à l'inscription (user_metadata.langue ; sinon le français).
# (titre du code de confirmation, titre du code d'oubli, durée, « ce n'est pas toi »)
TEXTES = {
    "fr": ("Ton code pour confirmer ton email :", "Ton code pour choisir un nouveau mot de passe :",
           "Écris-le dans l'appli. Il marche pendant une heure.", "Tu n'as rien demandé ? Ignore cet email."),
    "en": ("Your code to confirm your email:", "Your code to choose a new password:",
           "Enter it in the app. It works for one hour.", "Didn't ask for this? Ignore this email."),
    "ar": ("رمز تأكيد بريدك الإلكتروني:", "رمز اختيار كلمة مرور جديدة:",
           "اكتبه في التطبيق. يعمل لمدة ساعة واحدة.", "لم تطلب شيئًا؟ تجاهل هذه الرسالة."),
    "es": ("Tu código para confirmar tu email:", "Tu código para elegir una nueva contraseña:",
           "Escríbelo en la aplicación. Funciona durante una hora.", "¿No has pedido nada? Ignora este email."),
}


def modele(oubli: bool) -> str:
    def bloc(langue):
        t = TEXTES[langue]
        return (f'<div dir="{"rtl" if langue == "ar" else "ltr"}" style="max-width:420px;margin:0 auto;padding:28px 24px;'
                'font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1a1a19">'
                '<p style="margin:0 0 20px;font-weight:700">Mon Meal Prep</p>'
                f'<p style="margin:0 0 12px">{t[1] if oubli else t[0]}</p>'
                '<p dir="ltr" style="margin:0 0 16px;padding:14px 0;border-radius:12px;background:#f1f6df;text-align:center;'
                'font-size:30px;font-weight:700;letter-spacing:8px">{{ .Token }}</p>'
                f'<p style="margin:0 0 12px">{t[2]}</p><p style="margin:0;color:#777;font-size:13px">{t[3]}</p></div>')
    suite = "".join(f'{{{{ else if eq $l "{x}" }}}}{bloc(x)}' for x in ("ar", "es"))
    return ('{{ $l := printf "%v" .Data.langue }}{{ if eq $l "en" }}' + bloc("en") + suite + "{{ else }}" + bloc("fr") + "{{ end }}")


MODELES = {
    "mailer_subjects_confirmation": "Mon Meal Prep : {{ .Token }}",
    "mailer_subjects_recovery": "Mon Meal Prep : {{ .Token }}",
    "mailer_templates_confirmation_content": modele(False),
    "mailer_templates_recovery_content": modele(True),
    "mailer_otp_length": 6,
    "mailer_otp_exp": 3600,
}


def gestion(methode, chemin, corps=None):
    r = urllib.request.Request(f"https://api.supabase.com/v1/projects/{REF}/{chemin}", method=methode,
                               data=None if corps is None else json.dumps(corps).encode(),
                               headers={"Authorization": f"Bearer {JETON}", "Content-Type": "application/json", "User-Agent": "outils"})
    try:
        with urllib.request.urlopen(r, timeout=60) as rep:
            b = rep.read()
            return json.loads(b) if b else None
    except urllib.error.HTTPError as e:
        sys.exit(f"Supabase refuse ({e.code}) : {e.read().decode()[:400]}")


def etat():
    a = gestion("GET", "config/auth")
    noms = {s["name"] for s in gestion("GET", "secrets")}
    print("expéditeur      :", a.get("smtp_host") or "aucun")
    print("emails allumés  :", "oui" if "EMAILS_ACTIFS" in noms and a.get("smtp_host") else "non")
    print("textes en place :", "oui" if all(a.get(k) == v for k, v in MODELES.items()) else "non")


def expediteur() -> dict:
    if SMTP.exists():
        d = json.loads(SMTP.read_text())
        print("Expéditeur déjà enregistré :", d["adresse"], "(efface", SMTP, "pour en changer)")
        return d
    adresse = input("Adresse Gmail qui enverra les emails : ").strip()
    mdp = getpass.getpass("Mot de passe d'application (16 lettres, rien ne s'affiche) : ").replace(" ", "").strip()
    return {"adresse": adresse, "mot_de_passe": mdp}


def essai(adresse: str) -> str:
    """Un compte jetable à l'adresse « toi+essai@… » (même boîte) reçoit les deux emails. "" s'ils sont partis, sinon l'erreur."""
    nom, domaine = adresse.split("@")
    cible = f"{nom}+essai{secrets.token_hex(3)}@{domaine}"
    s, u = sb.appel("POST", "/auth/v1/admin/users", {"email": cible, "password": secrets.token_urlsafe(24) + "aA1", "email_confirm": False})
    if s >= 300:
        return f"compte d'essai : {s} {u}"
    try:
        for chemin, corps in (("resend", {"type": "signup", "email": cible}), ("recover", {"email": cible})):
            for k in range(6):                                 # Supabase met quelques secondes à prendre les nouveaux réglages
                s, rep = sb.appel("POST", f"/auth/v1/{chemin}", corps, cle=sb.ANON)
                if s < 300:
                    break
                time.sleep(5)
            else:
                return f"{chemin} : {s} {rep}"
        return ""
    finally:
        sb.appel("DELETE", f"/auth/v1/admin/users/{u['id']}")


def brancher():
    d = expediteur()
    try:                                                       # vérifié avant de toucher à quoi que ce soit
        with smtplib.SMTP_SSL(HOTE, PORT, context=ssl.create_default_context(), timeout=30) as s:
            s.login(d["adresse"], d["mot_de_passe"])
    except smtplib.SMTPAuthenticationError:
        sys.exit("Gmail refuse : il faut un « mot de passe d'application », pas ton mot de passe Gmail habituel. Rien n'a changé.")
    except OSError as e:
        sys.exit(f"Gmail injoignable ({e}). Rien n'a changé.")
    with os.fdopen(os.open(SMTP, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(d, f)
    gestion("PATCH", "config/auth", {"smtp_host": HOTE, "smtp_port": str(PORT), "smtp_user": d["adresse"], "smtp_pass": d["mot_de_passe"],
                                     "smtp_admin_email": d["adresse"], "smtp_sender_name": "Mon Meal Prep"})
    gestion("PATCH", "config/auth", {**MODELES, "rate_limit_email_sent": 30})       # par heure ; réglable avec un expéditeur seulement
    time.sleep(8)
    erreur = essai(d["adresse"])
    if erreur:
        sys.exit(f"L'expéditeur est enregistré, mais l'email d'essai n'est pas parti : {erreur}\nLes emails restent éteints, l'appli marche comme avant.")
    print("Deux emails d'essai sont partis vers", d["adresse"], ": regarde qu'ils sont arrivés, avec un code à 6 chiffres.")
    gestion("POST", "secrets", [{"name": "EMAILS_ACTIFS", "value": "1"}])
    print("C'est branché : l'inscription demande un code, « Mot de passe oublié » en envoie un.")


if __name__ == "__main__":
    if "--etat" in sys.argv:
        etat()
    elif "--modeles" in sys.argv:
        gestion("PATCH", "config/auth", MODELES); print("textes en place")
    elif "--couper" in sys.argv:
        gestion("DELETE", "secrets", ["EMAILS_ACTIFS"]); print("emails coupés : l'inscription est de nouveau immédiate")
    else:
        brancher()
