// 发布轨公钥（7d）——编译进包的 ed25519 公钥（SPKI DER, base64）。
// 发布流程：开发机 `node scripts/make-release.cjs --gen-key` 生成密钥对，
// 把 publicKey 填到这里（随包编译），privateKey 签 manifest（勿提交仓库）。
// 测试可用 settings.updatePublicKey 临时覆盖，不必改代码。

export const UPDATE_PUBLIC_KEY = '';
