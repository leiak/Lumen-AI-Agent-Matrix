/**
 * 登录页。
 *
 * 平台**不实现**登录（AS-12）：用户交互式认证完全在 Keycloak 侧完成，
 * 控制台只负责发起 OIDC 授权码 + PKCE 流程，并在回调后换回令牌。
 *
 * `return_to` 让登录完成后回到用户原本要去的地址（AS-13）。
 */
import { useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n/I18nContext";

export interface LoginPageProps {
  /** 登录成功后要回到的站内路径。 */
  returnTo?: string;
}

export function LoginPage({ returnTo }: LoginPageProps): JSX.Element {
  const { t } = useI18n();
  const { login } = useAuth();

  return (
    <main className="vs-login">
      <h1 className="vs-login__title">{t("auth.login.required")}</h1>
      <button
        type="button"
        className="vs-button vs-button--primary"
        onClick={() => {
          login(returnTo);
        }}
      >
        {t("auth.login")}
      </button>
    </main>
  );
}
