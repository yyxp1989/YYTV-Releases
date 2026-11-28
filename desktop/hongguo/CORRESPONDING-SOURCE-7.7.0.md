# 红果 7.7.0 对应源码

YYTV 的 Apple Silicon 版本包含红果短剧 7.7.0，来自上游提交 `92df757ed7be8ea658ee274a6a429b77f49e54e8`。下列链接提供该版红果及所附媒体组件的对应源码。

| 源码 | SHA-256 |
| --- | --- |
| [红果短剧](https://github.com/jackotom/hongguo-drama/releases/download/v7.7/hongguo-drama-7.7-source.zip) | `b9efcf6f585c6bdaa9e0fc0573d76504112079d1af8fcf46d01f9f45d0e72a3f` |
| [FFmpeg 和 x264](https://github.com/jackotom/hongguo-drama/releases/download/v7.7/ffmpeg-9.0.2-x264-b35605a-corresponding-source.tar.gz) | `bfcac890fe098e27bd1cdc4209837377ecaae3bea4fc5b1ea197ec4ab1c2b2e9` |
| [Librempeg 和 x264（arm64）](https://github.com/jackotom/hongguo-drama/releases/download/v7.7/librempeg-cb1f8f3-x264-b35605a-arm64-corresponding-source.tar.gz) | `f137ddc4f13213e25f8a2fa17e5c27857e6dd7decc903049e07f62cc52fc0d3c` |
| [libmedia](https://github.com/jackotom/hongguo-drama/releases/download/v7.7/libmedia-1.3.1-152f629-corresponding-source.tar.gz) | `148b3101c2909359a0cece00a0a735a76e3c1410f858bcb5e4f1d88935baa887` |

YYTV 的适配代码和构建脚本随本版 `YYTV-版本-source.tar.gz` 提供，入口为 `desktop/hongguo/adapter.cjs` 和 `desktop/hongguo/build.cjs`。
