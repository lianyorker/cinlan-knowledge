import type { ErrorCode } from "@cinlan/knowledge-sdk";
import { localizedRecord } from "./i18n.js";

/** hub 的错误枚举，加上两个只在浏览器侧出现的：连不上 hub、响应不是信封。 */
export type ClientErrorCode = ErrorCode | "NETWORK" | "BAD_RESPONSE";

const TEXT = localizedRecord<ClientErrorCode, string>(
  {
    INVALID_ARGUMENT: "请求参数不合法",
    REASON_REQUIRED: "这一步必须填写理由",
    UNAUTHORIZED: "key 无效、已吊销或用户已禁用",
    FORBIDDEN: "当前身份没有这项权限",
    NOT_FOUND: "对象不存在，或你无权查看",
    UNKNOWN_ACTION: "hub 不认识这个动作，panel 与 hub 的版本可能不一致",
    METHOD_NOT_ALLOWED: "请求方法不被允许",
    ALREADY_EXISTS: "同名对象已存在",
    VERSION_CONFLICT: "内容已被别人更新，当前版本比你编辑时的新",
    REVIEW_NOT_PENDING: "该申请已被处理或已失效",
    PAYLOAD_TOO_LARGE: "内容超过大小上限",
    RATE_LIMITED: "请求过于频繁，稍后再试",
    INTERNAL: "hub 内部错误",
    UNAVAILABLE: "hub 暂时不可用",
    NETWORK: "连不上 hub，请检查网络或 hub 是否在运行",
    BAD_RESPONSE: "hub 的响应格式不符合约定",
  },
  {
    INVALID_ARGUMENT: "Invalid request arguments",
    REASON_REQUIRED: "A reason is required for this action",
    UNAUTHORIZED: "Invalid, revoked, or disabled user key",
    FORBIDDEN: "Insufficient permissions for this action",
    NOT_FOUND: "Resource does not exist or you lack access",
    UNKNOWN_ACTION: "Unrecognized Hub action (Panel and Hub versions may differ)",
    METHOD_NOT_ALLOWED: "HTTP method not allowed",
    ALREADY_EXISTS: "An object with this name already exists",
    VERSION_CONFLICT: "Content was modified by someone else since you started editing",
    REVIEW_NOT_PENDING: "This review request has already been decided or is stale",
    PAYLOAD_TOO_LARGE: "Payload exceeds the maximum size limit",
    RATE_LIMITED: "Too many requests; please try again shortly",
    INTERNAL: "Internal Hub error",
    UNAVAILABLE: "Hub is temporarily unavailable",
    NETWORK: "Cannot reach Hub; check your network or verify Hub is running",
    BAD_RESPONSE: "Unexpected response format from Hub",
  },
);

export function describeErrorCode(code: ClientErrorCode): string {
  return TEXT[code];
}
