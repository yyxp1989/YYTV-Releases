# lvguo-core 对应源码

YYTV 的 Apple Silicon 版本使用 lvguo-core 1.1.3，ABI v1，固定在绿果 v3.1.5 的提交 `b6a23b0757f5fe77a451a5925133aeba0f00e45a`。源码及锁文件见[上游固定提交](https://github.com/Amor5207/lvguo-core/tree/b6a23b0757f5fe77a451a5925133aeba0f00e45a)。Core 采用 GPL-3.0，许可证随二进制提供。

Core 1.1.3 内含 HEVC 等级校正。YYTV 保留原有账号会话和 Core 历史文件的 JSON 写入格式，升级和回滚共用原资料目录。

在 Apple Silicon Mac 上安装 Rust/Cargo 和 Xcode Command Line Tools 后，从 YYTV 根目录执行 `node desktop/hongguo/build-lvguo.cjs`。脚本校验上游源码摘要，并应用 YYTV 的目录、媒体访问和进程适配。[构建脚本](build-lvguo.cjs) · [宿主程序](lvguo-helper.rs)
