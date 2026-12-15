import { useState } from "react";
import { Button, Input } from "tdesign-react";
import { useApp } from "../app/context.js";
import { BrandMark } from "../app/BrandMark.js";
import { toApiError } from "../app/ui.js";
import { describeErrorCode } from "../lib/errors.js";

/** 登录：面板与 Hub 同源，地址不需要用户填写；User Key 从表单输入 → `auth/verify`。 */
export function LoginPage() {
  const app = useApp();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; text: string; detail: string } | null>(null);

  const submit = async () => {
    const trimmed = key.trim();
    if (!trimmed) {
      setError({ code: "UNAUTHORIZED", text: "请输入 User Key", detail: "" });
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
      <div className="ck-login-card">
        <BrandMark size={44} />
        <h1 className="ck-login-title">星澜记忆</h1>
        <p className="ck-login-sub">使用个人密钥登录团队知识库</p>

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
          <span className="ck-field-hint">仅在当前标签页保存，关闭后需要重新登录。</span>
        </label>

        {app.authNotice && !error ? (
          <p className="ck-login-error" role="status">
            {app.authNotice}
          </p>
        ) : null}
        {error ? (
          <p className="ck-login-error" role="alert">
            {error.text}
            {error.detail ? `（${error.detail}）` : ""}
          </p>
        ) : null}

        <Button theme="primary" size="large" block loading={busy} onClick={() => void submit()}>
          登录
        </Button>
        <p className="ck-login-foot">
          没有密钥？请联系系统管理员获取。新密钥只在创建时显示一次。
        </p>
      </div>
    </div>
  );
}
