# lvguo-core 对应源码

YYTV 的 Apple Silicon 构建使用 lvguo-core 1.1.10，ABI v1，固定在 `core-v1.1.10` 的提交 `870e8f7bd479dec711bc9fe689fc00b3e03398af`。Core 采用 GPL-3.0，许可证随二进制提供。[上游固定提交](https://github.com/Amor5207/lvguo-core/tree/870e8f7bd479dec711bc9fe689fc00b3e03398af)

Core 保留 HEVC 等级校正，并支持先发送已缓冲的媒体头部和索引、分段中断后按字节续拉。YYTV 通过关闭标准输入触发 Core 收尾，超过 750 毫秒时结束辅助进程。账号会话和 Core 历史文件继续使用原来的目录和 JSON 写入格式。

在 Apple Silicon Mac 上安装 Rust/Cargo 和 Xcode Command Line Tools 后，从 YYTV 根目录执行 `node desktop/hongguo/build-lvguo.cjs`。脚本校验上游源码摘要，并应用 YYTV 的目录、媒体访问和进程适配。[构建脚本](build-lvguo.cjs) · [宿主程序](lvguo-helper.rs)
