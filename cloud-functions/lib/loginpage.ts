/**
 * The page a browser signs in on.
 *
 * It is the app's own screen, not a form beside it: `/app.css` is the official
 * stylesheet (the same tokens, fonts, focus ring and dark theme the window
 * uses), the mark is the bird from `index.html`, and the card borrows the
 * panel, pill and accent the rest of magpie is drawn with.
 */
const BIRD =
  "M1.5 5.5C1.3 5.7 1.2 6.5 1.2 6.9C1.2 6.9 1.2 7 1.2 7.1C1.1 7.4 1.3 8 1.4 8.3C1.4 8.4 1.5 8.5 1.5 8.7C1.5 8.9 1.7 9 1.8 9.3C2.2 9.9 2.2 10 2.3 10.1C2.4 10.2 2.5 10.3 2.6 10.5C2.8 10.8 3 11.1 3.2 11.3C3.3 11.3 3.4 11.6 3.6 11.8C3.8 12 4.1 12.4 4.2 12.5C4.7 13 5.2 13.7 5.4 13.9C6 14.5 6.5 15.1 6.7 15.3C6.7 15.4 6.9 15.5 6.9 15.7C7.3 15.9 7.7 16.5 7.9 16.8C7.9 16.8 8 16.9 8 16.9C8.1 16.9 8.2 17.2 8.2 17.3C8.2 17.3 8.1 17.2 8.1 17.1C7.9 16.9 7.9 16.9 7.6 16.6C7.5 16.5 7.4 16.5 7.4 16.3C7.2 16.2 6.7 15.7 6.3 15.2C6.1 15.1 6 14.9 6 14.9C5.9 14.8 5.7 14.7 5.7 14.6C5.6 14.5 5.4 14.3 5.3 14.2C5.1 14.1 4.9 13.8 4.7 13.5C4.5 13.3 4.2 13.1 4.1 12.9C4.1 12.9 3.8 12.7 3.8 12.5C3.5 12.3 3 11.8 2.8 11.4C1.8 10.5 0.9 9.6 0.7 9.6C0.6 9.7 0.6 9.8 0.5 10C0.5 10.1 0.6 10.2 0.5 10.3C0.5 10.4 0.6 10.5 0.6 10.6C0.5 10.7 0.5 10.9 0.6 11C0.5 11.1 0.6 11.4 0.6 11.5C0.9 12.9 1.3 13.8 2.8 14.9C2.9 15.1 3.3 15.3 3.4 15.4C3.4 15.5 3.6 15.6 3.7 15.7C4.2 16 6.4 17.8 7 18.4C7.4 18.8 7.4 18.8 7.5 18.9C7.6 19 7.7 19 7.7 19.1C7.7 19.2 7.8 19.2 7.9 19.2C7.9 19.3 8.1 19.4 8.1 19.5C8.2 19.6 8.2 19.7 8.3 19.7C8.3 19.7 8.3 19.7 8.2 19.7C8.2 19.6 8.1 19.6 8 19.6C7.9 19.5 7.9 19.4 7.8 19.4C7.7 19.3 7.6 19.2 7.6 19.2C7.6 19.1 7.5 19 7.3 18.9C7.2 18.9 6.9 18.6 6.7 18.4C6.1 17.8 4.5 16.6 3.5 16C3.4 15.8 3 15.6 2.9 15.5C2.6 15.3 1.5 14.6 0.9 14.3C0.7 14.1 0.6 14.1 0.6 14.2C0.5 14.5 0.8 15.9 0.9 16.1C0.9 16.2 1 16.2 0.9 16.3C1.2 16.8 1.9 17.6 2.7 18.3C2.8 18.5 4 19.2 4.7 19.5C6.2 20.5 6.6 20.7 7.4 21.5C8.2 22.2 8.7 22.7 9.3 23.6C9.5 24.1 9.9 24.4 10.3 25.3C10.4 25.5 10.5 25.8 10.5 25.8C10.7 25.8 10.8 25.7 11 25.4C11.6 25 11.9 24.6 12.3 24.3C12.8 24 13 23.8 13 23.7C13.1 23.7 13.1 23.8 13 24C12 24.8 11 26 10.2 26.9C10.1 27.1 9.9 27.5 9.7 27.7C9.5 27.8 9.4 28 9.4 28C9.4 28 9.3 28.3 9.1 28.5C8.6 29.2 7.7 30.8 7.7 30.9C7.7 31 7.8 31 8.3 30.8C9 30.4 9.5 30.2 10.4 30C11.7 29.6 12.5 29.6 11.6 30C10.5 30.2 9.7 30.6 9.2 31.2C8.8 31.7 8.8 31.7 9.3 31.7C10.1 31.8 10.9 31.9 11.6 32.2C12.8 32.7 13.5 33.1 15.5 34.8C16.4 35.5 17.3 36.2 17.8 36.4C17.9 36.5 18.1 36.7 18.2 36.8C19.1 37.3 21.2 38.1 22.3 38.3C22.4 38.3 22.7 38.3 22.8 38.3C22.8 38.5 23 38.5 23 38.5C23.1 38.5 23.2 38.5 23.3 38.5C23.6 38.6 25.9 38.6 26.1 38.5C26.2 38.5 26.3 38.5 26.4 38.5C26.5 38.5 26.6 38.5 26.7 38.3C26.7 38.3 27 38.3 27.1 38.3C28.3 38.1 30.2 37.3 31.4 36.7C31.5 36.7 31.7 36.4 31.8 36.4C32.2 36.2 33.2 35.4 33.4 35.2C34.2 34.5 35.5 33 35.8 32.6C35.8 32.5 36 32.2 36.1 32C36.4 31.8 36.6 31.4 36.6 31.2C36.7 31.1 36.8 30.9 36.9 30.8C37.2 30.4 37.5 29.6 37.7 29.2C37.7 29.1 37.8 28.7 37.9 28.7C38.1 28.5 38.4 27.1 38.5 26.8C39 25.2 39.1 23.7 39 22.4C39 22.2 38.9 21.9 38.9 21.8C38.9 21.7 38.9 21.6 38.9 21.4C38.6 20.5 38.5 19.9 38.2 19C37.9 18.5 37.5 17.5 37.3 17.2C37 16.8 36.8 15.8 36.8 15.2C36.8 13.8 37.7 12.7 39.6 12.2C40.1 12.1 41.3 11.8 42.1 11.7C43.5 11.5 43.5 11.5 43.4 11.3C42.9 10.7 40.9 9.9 39.2 9.7C37.9 9.5 38.1 9.5 37.6 9C37 8.6 36.4 8 36 7.9C36 7.8 35.8 7.8 35.7 7.7C35.1 7.3 34.2 7 33.1 6.9C32.6 6.7 31.6 6.9 31 7C29.6 7.3 28.3 8 27.3 9.2C26.7 9.8 26.2 10.8 25.7 11.7C25.5 12.1 24.8 13.4 24.7 13.7C24.6 13.9 24.5 14.1 24.1 14.7C23.5 15.7 22.1 16.9 20.6 17.8C20.5 18 20.3 18.2 20.1 18.3C19.7 18.5 19.4 18.8 19.1 19C18.9 19.1 18.7 19.3 18.5 19.4C18 19.8 17.2 20.3 17 20.5C16.9 20.5 16.8 20.6 16.7 20.7C16.3 20.8 16.1 20.9 16 20.9C15.5 20.8 14.9 20.5 14.2 20.2C13.7 19.8 12.7 18.9 12.4 18.6C12.3 18.5 12.2 18.4 12.1 18.2C11.9 18 11.2 17.1 11 16.6C10.9 16.5 10.8 16.4 10.7 16.3C10.7 16.2 10.6 16.1 10.6 15.9C10.5 15.9 10.4 15.7 10.4 15.6C10.3 15.5 10.2 15.2 10.1 15C10 14.8 9.8 14.4 9.7 14.2C9.6 14 9.5 13.7 9.4 13.6C9.4 13.4 9.3 13.2 9.2 13C9.2 12.8 9 12.6 9 12.5C8.9 12.3 8.7 12.1 8.7 12C8.7 12 8.5 11.7 8.5 11.7C8.3 11.2 8.2 10.9 7.5 10C6.4 8.3 4.2 6.4 2.7 5.8C2 5.5 1.6 5.4 1.5 5.5ZM28.4 16.7C29.2 16.9 29.7 17.2 29.9 17.7C30.1 18.2 30 18.9 29.6 19.4C29.2 19.9 28.2 20.9 27.6 21.2C26.8 21.7 25.3 22.4 24.2 22.7C23.9 22.8 23.6 22.9 23.5 22.9C22.8 23.2 20.7 23.7 19.6 24C19 24.2 18.4 24.3 18.1 24.4C17.9 24.4 16.1 24.9 15.3 25.1C14.6 25.2 14.7 25.1 15.7 23.6C16.4 22.7 18.5 20.6 19.4 19.9C20.8 18.8 21.4 18.4 23.2 17.6C23.8 17.4 25.6 16.8 25.9 16.8C25.9 16.8 26.3 16.8 26.6 16.7C26.8 16.7 28.2 16.7 28.4 16.7ZM30.4 20.2C30.5 20.3 30.6 20.6 30.6 20.7C31.7 23.1 33.4 24.6 35.6 25.3C36.1 25.5 36.7 25.7 37.2 25.8C37.7 25.8 37.8 25.9 37.8 26.1C37.7 26.2 37.7 26.3 37.7 26.5C37.7 26.6 37.7 26.8 37.6 27C37.4 28.5 36.8 29.9 36.1 31C36.1 31.2 35.9 31.4 35.9 31.6C35.7 31.9 35.2 32.6 34.7 33.3C32.6 35.6 29.7 37.3 26.6 37.8C26.5 37.8 26.3 37.9 26.2 37.9C25.8 37.9 23.7 37.9 23.3 37.9C23.2 37.9 23 37.8 22.9 37.8C21.1 37.6 19.3 36.8 18 35.7C17.7 35.4 17 34.7 16.8 34.5C16.3 33.8 16.1 33 16.3 32.5C16.5 31.8 16.8 31.6 17.9 31.1C19.1 30.5 19.4 30.4 20.2 30C21.4 29.4 23.2 28.4 23.9 27.9C23.9 27.8 24.2 27.7 24.5 27.6C26.3 26.3 28 24.6 28.9 22.9C29.5 22.2 29.7 21.6 29.9 20.7C30.1 20 30.2 19.9 30.4 20.2Z";

type Language = "en" | "zh" | "zh-TW" | "ja" | "de" | "ko";

const WORDS: Record<Language, Record<string, string>> = {
  en: {
    title: "Sign in",
    sub: "The admin of this deployment.",
    user: "Email or user",
    password: "Password",
    go: "Sign in",
    bad: "Wrong user or password.",
    wait: "Too many tries. Wait a moment and try again.",
    noAccount: "This deployment has no admin account yet.",
    hint: "Set MAGPIE_ADMIN_USER and MAGPIE_ADMIN_PASSWORD in the project's environment variables, then reload this page.",
    tagline: "All your plans, one pool. Any agent.",
  },
  zh: {
    title: "登录",
    sub: "这个部署的管理员。",
    user: "邮箱或用户名",
    password: "密码",
    go: "登录",
    bad: "用户名或密码不对。",
    wait: "尝试太频繁，请稍后再试。",
    noAccount: "这个部署还没有管理员账号。",
    hint: "在项目的环境变量里设置 MAGPIE_ADMIN_USER 和 MAGPIE_ADMIN_PASSWORD，然后刷新本页。",
    tagline: "所有套餐一个池子，任何 Agent 都能用。",
  },
  "zh-TW": {
    title: "登入",
    sub: "這個部署的管理員。",
    user: "電子郵件或使用者名稱",
    password: "密碼",
    go: "登入",
    bad: "使用者名稱或密碼不對。",
    wait: "嘗試太頻繁，請稍後再試。",
    noAccount: "這個部署還沒有管理員帳號。",
    hint: "在專案的環境變數裡設定 MAGPIE_ADMIN_USER 和 MAGPIE_ADMIN_PASSWORD，然後重新整理本頁。",
    tagline: "所有方案一個池子，任何 Agent 都能用。",
  },
  ja: {
    title: "サインイン",
    sub: "このデプロイの管理者。",
    user: "メールアドレスまたはユーザー名",
    password: "パスワード",
    go: "サインイン",
    bad: "ユーザー名またはパスワードが違います。",
    wait: "試行が多すぎます。しばらく待ってからやり直してください。",
    noAccount: "このデプロイにはまだ管理者アカウントがありません。",
    hint: "プロジェクトの環境変数に MAGPIE_ADMIN_USER と MAGPIE_ADMIN_PASSWORD を設定し、このページを再読み込みしてください。",
    tagline: "すべてのプランをひとつのプールに。どのエージェントでも。",
  },
  de: {
    title: "Anmelden",
    sub: "Der Administrator dieser Bereitstellung.",
    user: "E-Mail oder Benutzername",
    password: "Passwort",
    go: "Anmelden",
    bad: "Benutzer oder Passwort ist falsch.",
    wait: "Zu viele Versuche. Bitte kurz warten.",
    noAccount: "Diese Bereitstellung hat noch kein Administratorkonto.",
    hint: "MAGPIE_ADMIN_USER und MAGPIE_ADMIN_PASSWORD in den Umgebungsvariablen des Projekts setzen und diese Seite neu laden.",
    tagline: "Alle Tarife, ein Pool. Jeder Agent.",
  },
  ko: {
    title: "로그인",
    sub: "이 배포의 관리자입니다.",
    user: "이메일 또는 사용자 이름",
    password: "비밀번호",
    go: "로그인",
    bad: "사용자 이름 또는 비밀번호가 올바르지 않습니다.",
    wait: "시도가 너무 많습니다. 잠시 후 다시 시도하세요.",
    noAccount: "이 배포에는 아직 관리자 계정이 없습니다.",
    hint: "프로젝트 환경 변수에 MAGPIE_ADMIN_USER 와 MAGPIE_ADMIN_PASSWORD 를 설정한 뒤 이 페이지를 새로 고치세요.",
    tagline: "모든 요금제를 하나의 풀로. 어떤 에이전트든.",
  },
};

/** The browser's language, as the app names its own. */
export function languageOf(req: Request): Language {
  const header = (req.headers.get("accept-language") ?? "").toLowerCase();
  if (header.indexOf("zh-tw") >= 0 || header.indexOf("zh-hk") >= 0 || header.indexOf("zh-hant") >= 0) return "zh-TW";
  if (header.indexOf("zh") >= 0) return "zh";
  if (header.indexOf("ja") >= 0) return "ja";
  if (header.indexOf("ko") >= 0) return "ko";
  if (header.indexOf("de") >= 0) return "de";
  return "en";
}

/** The page: the app's card, its own field, its accent button. */
export function loginPage(req: Request, hasAccount: boolean, problem: string): Response {
  const lang = languageOf(req);
  const t = WORDS[lang];
  const message =
    problem === "bad" ? `<p class="lg-bad">${t["bad"]}</p>` : problem === "wait" ? `<p class="lg-bad">${t["wait"]}</p>` : "";
  const form = hasAccount
    ? `<form method="post" action="/login" autocomplete="on">
        ${message}
        <label class="lg-field"><span>${t["user"]}</span><input name="user" type="text" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></label>
        <label class="lg-field"><span>${t["password"]}</span><input name="password" type="password" autocomplete="current-password" required></label>
        <button class="lg-go" type="submit">${t["go"]}</button>
      </form>`
    : `<p class="lg-note">${t["noAccount"]}</p><p class="lg-hint">${t["hint"]}</p>`;

  return new Response(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${t["title"]} · magpie</title>
<link rel="stylesheet" href="/app.css">
<style>
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font-family: var(--font); -webkit-font-smoothing: antialiased; }
  .lg-sheet { width: min(348px, calc(100vw - 40px)); padding: 26px 26px 22px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--shadow); }
  .lg-mark { display: flex; align-items: center; gap: 9px; }
  .lg-mark svg { width: 30px; height: 30px; display: block; color: var(--fg); }
  .lg-mark .lg-name { font-weight: 600; letter-spacing: .01em; font-size: 17px; }
  h1 { margin: 18px 0 3px; font-size: 15px; font-weight: 600; letter-spacing: -.005em; }
  .lg-sub { margin: 0 0 16px; font-size: 12.5px; color: var(--muted); }
  .lg-field { display: block; margin: 0 0 11px; }
  .lg-field span { display: block; font-size: 11.5px; color: var(--muted); margin: 0 0 5px; }
  .lg-field input { display: block; width: 100%; box-sizing: border-box; padding: 9px 11px; font: inherit; font-size: 13.5px; color: var(--fg); background: var(--pill); border: 1px solid transparent; border-radius: 9px; }
  .lg-field input:hover { background: var(--pill-hover); }
  .lg-field input:focus-visible { outline: var(--ring-w) solid var(--accent); outline-offset: var(--ring-off); background: var(--card); }
  .lg-go { width: 100%; margin: 6px 0 0; padding: 9px 12px; font: inherit; font-size: 13.5px; font-weight: 600; color: var(--accent-fg); background: var(--accent); border-radius: 9px; cursor: pointer; }
  .lg-go:hover { filter: brightness(1.06); }
  .lg-bad { margin: 0 0 12px; padding: 8px 10px; font-size: 12.5px; color: var(--red); background: var(--red-soft); border-radius: 8px; }
  .lg-note { margin: 0 0 6px; font-size: 13px; }
  .lg-hint { margin: 0; font-size: 12.5px; color: var(--muted); }
  .lg-tagline { margin: 18px 0 0; padding-top: 14px; border-top: 1px solid var(--line-2); font-size: 11.5px; color: var(--faint); text-align: center; }
  @media (prefers-color-scheme: dark) { .lg-sheet { box-shadow: none; } }
</style></head>
<body><main class="lg-sheet">
  <div class="lg-mark"><svg viewBox="0 0 44 44" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${BIRD}"/></svg><span class="lg-name">magpie</span></div>
  <h1>${t["title"]}</h1>
  <p class="lg-sub">${t["sub"]}</p>
  ${form}
  <p class="lg-tagline">${t["tagline"]}</p>
</main></body></html>`,
    {
      status: hasAccount ? 200 : 503,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" },
    },
  );
}
