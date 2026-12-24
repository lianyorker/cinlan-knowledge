import { useState } from "react";
import { Button, Input } from "tdesign-react";
import { MoonIcon, SunnyIcon } from "tdesign-icons-react";
import { useApp } from "../app/context.js";
import { BrandMark } from "../app/BrandMark.js";
import { toApiError } from "../app/ui.js";
import { describeErrorCode } from "../lib/errors.js";
import { useI18n } from "../lib/i18n.js";

/** 登录：面板与 Hub 同源，地址不需要用户填写；User Key 从表单输入 → `auth/verify`。 */
export function LoginPage(props: { dark?: boolean; toggleTheme?(): void } = {}) {
  const app = useApp();
  const { lang, toggleLang, tr } = useI18n();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; text: string; detail: string } | null>(null);

  const submit = async () => {
    const trimmed = key.trim();
    if (!trimmed) {
      setError({ code: "UNAUTHORIZED", text: tr("请输入 User Key", "Please enter your User Key"), detail: "" });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await app.login(trimmed);
    } catch (cause) {
      const api = toApiError(cause);
      setError({ code: api.code, text: describeErrorCode(api.code), detail: api.detail });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ck-login">
      <div className="ck-login-toolbar">
        <a
          className="ck-icon-btn"
          href="https://lianyorker.github.io/cinlan-knowledge/"
          target="_blank"
          rel="noopener noreferrer"
          style={{ width: "auto", padding: "0 12px", fontSize: 12.5, fontWeight: 600, textDecoration: "none" }}
        >
          {tr("官网首页", "Website")}
        </a>
        <button
          type="button"
          className="ck-icon-btn ck-lang-btn"
          aria-label={lang === "zh" ? "Switch to English" : "切换为简体中文"}
          title={lang === "zh" ? "Switch to English" : "切换为简体中文"}
          onClick={toggleLang}
        >
          {lang === "zh" ? "EN" : "中"}
        </button>
        {props.toggleTheme && (
          <button
            type="button"
            className="ck-icon-btn"
            aria-label={props.dark ? tr("切换浅色主题", "Switch to light theme") : tr("切换深色主题", "Switch to dark theme")}
            onClick={props.toggleTheme}
          >
            {props.dark ? <SunnyIcon /> : <MoonIcon />}
          </button>
        )}
      </div>
      <div className="ck-login-card">
        <BrandMark size={44} />
        <h1 className="ck-login-title">{tr("星澜记忆", "Cinlan Memory")}</h1>
        <p className="ck-login-sub">{tr("使用个人密钥登录团队知识库", "Sign in to your team knowledge hub with a personal key")}</p>

        <label className="ck-field">
          <span className="ck-field-label">User Key</span>
          <Input
            type="password"
            value={key}
            onChange={(value) => setKey(value)}
            placeholder="ck_…"
            autocomplete="off"
            onEnter={() => void submit()}
          />
          <span className="ck-field-hint">{tr("仅在当前标签页保存，关闭后需要重新登录。", "Stored in sessionStorage for this tab only.")}</span>
        </label>

        {app.authNotice && !error ? (
          <p className="ck-login-error" role="status">
            {app.authNotice}
          </p>
        ) : null}
        {error ? (
          <p className="ck-login-error" role="alert">
            {error.text}
            {error.detail ? ` (${error.detail})` : ""}
          </p>
        ) : null}

        <Button theme="primary" size="large" block loading={busy} onClick={() => void submit()}>
          {tr("登录", "Sign In")}
        </Button>
        <p className="ck-login-foot">
          {tr("没有密钥？请联系系统管理员获取。新密钥只在创建时显示一次。", "No key yet? Contact your System Admin. New keys are displayed only once upon creation.")}
        </p>
      </div>
    </div>
  );
}
