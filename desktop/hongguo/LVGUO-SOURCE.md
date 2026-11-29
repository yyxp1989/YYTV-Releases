# lvguo-core 对应源码

YYTV 的 Apple Silicon 版本使用 lvguo-core 1.0.0，ABI v1，固定在绿果 v3.0.3 的提交 `99061b87e2bb9a81f991bf9eab6bbfef93ea1c88`。源码及锁文件见[上游固定提交](https://github.com/Amor5207/lvguo-core/tree/99061b87e2bb9a81f991bf9eab6bbfef93ea1c88)。Core 采用 GPL-3.0，许可证随二进制提供。

在 Apple Silicon Mac 上安装 Rust/Cargo 和 Xcode Command Line Tools 后，从 YYTV 根目录执行 `node desktop/hongguo/build-lvguo.cjs`。脚本校验上游源码摘要，并应用 YYTV 的目录、媒体访问和进程适配。[构建脚本](build-lvguo.cjs) · [宿主程序](lvguo-helper.rs)
