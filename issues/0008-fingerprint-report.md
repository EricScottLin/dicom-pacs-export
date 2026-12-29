# doctor --report 脱敏指纹

**优先级**：P0 · 贡献体系的地基
**编号**：#0008

没有这个，新平台贡献者只能贴真实分享链接（泄露风险）或什么都不给。
见 `docs/30-contribution-guide.md` §2。

- [ ] 采集：页面 URL 结构、请求路径、请求/响应字段形状、页面全局变量、DOM 锚点、cookie/storage 键名
- [ ] 脱敏：所有值 → `type:length`；UID/姓名/日期/长串全部替换
- [ ] PHI lint：命中身份证/UUID/日期/`X=<长base64>` 时拒绝输出
- [ ] 输出符合文档里的 JSON schema
- [ ] 自带单测：喂一段含 PHI 的输入，断言输出里不含原值
