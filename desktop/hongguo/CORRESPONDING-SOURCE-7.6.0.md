# 红果 7.6.0 对应源码

YYTV 的 Apple Silicon 版本包含红果短剧 7.6.0，来自上游提交 `6a3df3b0b03e8a63589a73e375e9058f181930e8`。以下是该版原始源码和实际分发的媒体组件源码，均可直接下载。

| 源码 | SHA-256 |
| --- | --- |
| [红果短剧](https://github.com/jackotom/hongguo-drama/releases/download/v7.6/hongguo-drama-7.6-source.zip) | `579af5c48d0730da546a49cccb630cdcd148cea5979b4e870002f9be7b0e8c52` |
| [FFmpeg 和 x264](https://github.com/jackotom/hongguo-drama/releases/download/v7.6/ffmpeg-9.0.2-x264-b35605a-corresponding-source.tar.gz) | `bfcac890fe098e27bd1cdc4209837377ecaae3bea4fc5b1ea197ec4ab1c2b2e9` |
| [Librempeg 和 x264（arm64）](https://github.com/jackotom/hongguo-drama/releases/download/v7.6/librempeg-cb1f8f3-x264-b35605a-arm64-corresponding-source.tar.gz) | `f137ddc4f13213e25f8a2fa17e5c27857e6dd7decc903049e07f62cc52fc0d3c` |
| [libmedia](https://github.com/jackotom/hongguo-drama/releases/download/v7.6/libmedia-1.3.1-152f629-corresponding-source.tar.gz) | `148b3101c2909359a0cece00a0a735a76e3c1410f858bcb5e4f1d88935baa887` |

YYTV 的适配代码和构建脚本位于同一发布页的 `YYTV-版本-source.tar.gz`，主要入口为 `desktop/hongguo/adapter.cjs` 和 `desktop/hongguo/build.cjs`。
