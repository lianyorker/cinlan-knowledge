import type { ErrorCode } from "@cinlan/knowledge-sdk";

/** hub 的错误枚举，加上两个只在浏览器侧出现的：连不上 hub、响应不是信封。 */
export type ClientErrorCode = ErrorCode | "NETWORK" | "BAD_RESPONSE";

const TEXT: Record<ClientErrorCode, string> = {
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
};

export function describeErrorCode(code: ClientErrorCode): string {
  return TEXT[code];
}
