# YYTV 本机书架只读 API

本机书架接口默认关闭。启动 YYTV 桌面版，在「设置 → MCP」开启「MCP 服务」，然后在同一台 Mac 的终端运行以下命令。无需开启局域网共享，也无需密码、Cookie 或 Token。

```sh
curl --noproxy '*' -fsS http://127.0.0.1:19392/api/bookshelf
```

仅监听 IPv4 回环地址。请按示例使用数字地址，避免代理转发。所有能够连接本机该端口的进程都能读取书架文本和进度，包括本机其他用户的程序。不要将此端口映射或代理到外网。接口拒绝带有 Origin、Referer、浏览器站点标记或转发标记的请求，不支持在网页中直接访问。关闭 MCP 服务或退出 YYTV 会停止监听。重新打开 YYTV 时沿用上次的开关设置。

## 调用顺序

仅支持 GET，默认返回 UTF-8 JSON。以下路径相对于 `http://127.0.0.1:19392`。从书架列表取得 `id`，再从章节目录取得 `index`。请直接使用返回值。章节从 0 开始编号，分段下载的目录可能从非零编号开始。

| 请求 | 返回内容 |
| --- | --- |
| `/api/bookshelf` | `books` 数组，按加入书架时间倒序排列。只含书架中的文本作品，不含漫画、仅在书单中的作品或单独的阅读历史。 |
| `/api/bookshelf/{id}` | 书籍摘要及 `sourceStatus`、`intro`、`kind`、`wordCount`、`progress`。无阅读进度时为 `null`。 |
| `/api/bookshelf/{id}/chapters` | `id` 和 `chapters` 数组，每章有 `index` 和 `title`。 |
| `/api/bookshelf/{id}/chapters/{index}` | `id`、`index`、`title`、`content` 和 `from`。支持 `?format=json`。 |
| `/api/bookshelf/{id}/chapters/{index}?format=text` | 成功时仅返回 UTF-8 纯文本正文，保留换行。 |

书籍摘要包括 `id`、`name`、`author`、`latestChapter` 和 `status`（ongoing、completed 或 unknown）。进度包含 `chapterIndex`、`chapterTitle`、`offset`、可选的 `characterOffset` 及毫秒时间戳 `updatedAt`。

`sourceStatus` 表示已绑定的书源状态。enabled 为启用，unbound 为尚未选择阅读版本，missing 为原书源已移除，disabled 为停用。仍有匹配的下载或缓存时可离线读取。接口不会自行换源或将书名发送到其他书源搜索。

正文响应示例

```json
{"id":"book-demo","index":2,"title":"第三章","content":"第一段。\n第二段。","from":"download"}
```

### Python 读取书架第一本书的首个可用章节

仅使用标准库。示例不使用系统代理。

```python
import json
from urllib.request import build_opener, ProxyHandler
from urllib.error import HTTPError

base = "http://127.0.0.1:19392/api/bookshelf"
client = build_opener(ProxyHandler({}))

def get(path=""):
    try:
        with client.open(base + path, timeout=70) as response:
            return json.load(response)
    except HTTPError as error:
        raise RuntimeError(error.code, json.load(error)["error"]) from error

books = get()["books"]
if not books:
    raise SystemExit("书架里没有文本作品")
path = "/" + books[0]["id"]
book = get(path)
print(book["name"], book["progress"])
chapters = get(path + "/chapters")["chapters"]
if not chapters:
    raise SystemExit("目录为空")
chapter = get(path + "/chapters/" + str(chapters[0]["index"]))
print(chapter["title"], chapter["from"])
print(chapter["content"])
```

### curl 读取纯文本

将下方示例 ID 和序号换成列表与目录中返回的值。

```sh
base=http://127.0.0.1:19392/api/bookshelf
id=book-demo
index=2
curl --noproxy '*' -fsS "$base/$id"
curl --noproxy '*' -fsS "$base/$id/chapters"
curl --noproxy '*' -fsS "$base/$id/chapters/$index?format=text"
```

## 读取规则

- 优先使用本机缓存目录和已完成的下载目录。没有本地目录或所查章节不在本地目录时，才向已启用的当前书源查询。在线目录在内存中复用 60 秒。若只下载部分章节，本地目录可能不完整。需要最新目录时可先在 YYTV 打开该书刷新目录。
- 正文依次尝试 YYTV 已完成的 TXT 下载（`download`）、正文缓存（`cache`）、当前书源（`online`）。仅使用匹配的阅读来源和下载记录。下载文件移动、删除、格式不匹配或超过 64 MiB 时跳过文件读取。接口不接受文件路径、书源规则或自定义网址。
- 读取不改变书架、阅读进度、未读状态或持久正文缓存。在线读取会请求书源网站，可使用 YYTV 已有的登录会话。遇到登录或验证码请在 App 内处理后重试。
- 建议顺序读取。并发上限为 4，单章正文上限为 8 MiB。调用方可设置 70 秒超时。

## 错误与端口

错误返回 JSON，例如 `{"error":"未找到书架小说或章节"}`，包括纯文本请求的错误。

| 状态码 | 处理方式 |
| --- | --- |
| 400 / 405 | 核对查询参数，使用 GET，不上传请求体。 |
| 403 | 检查是否使用数字回环地址、网页或代理。 |
| 404 | 检查路径、书架 ID 和目录中的章节编号。 |
| 409 | 无可用本地内容，按返回的 `reason`（unbound、missing 或 disabled）在 YYTV 中选择阅读版本、换源或启用书源。 |
| 413 / 429 | 章节过大或同时请求过多。 |
| 502 | 书源不可用，检查网络、登录和验证状态。 |
| 503 | 等待主窗口加载，或检查书源是否启用、是否有本地内容。 |

端口被占用时 YYTV 会继续启动，但不会改用随机端口。可通过 `lsof -nP -iTCP:19392 -sTCP:LISTEN` 确认监听者是 YYTV。需要改端口或临时关闭接口时，先完全退出 YYTV，再任选一条命令启动。环境变量只对本次进程生效。指定端口不会自动启用服务。

```sh
YYTV_BOOKSHELF_PORT=19393 /Applications/YYTV.app/Contents/MacOS/YYTV
YYTV_BOOKSHELF_PORT=0 /Applications/YYTV.app/Contents/MacOS/YYTV
```
