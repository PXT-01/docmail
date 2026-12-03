# Outlook / Hotmail Mail Reader — Website & Telegram Bot

Hệ thống đọc email **Hotmail / Outlook / Live** tốc độ cao xây dựng trên **Node.js + Express**, kết hợp đồng thời **Website quản trị/đọc mail (3 cột Trắng – Đen)** và **Telegram Bot tra cứu hòm thư nhanh theo địa chỉ email** trên cùng một kho dữ liệu mã hóa thống nhất, triển khai miễn phí trên **Render** mà không cần VPS.

---

## Luồng hoạt động chính

### 1. Tra cứu email đã import trên Telegram Bot
- **Admin** import sẵn danh sách tài khoản trên Website (giữ nguyên toàn bộ dữ liệu đã import trước đó, không cần import lại) và gán quyền đọc cho **Telegram User ID** của từng khách hàng (ngay lúc import hoặc bấm biểu tượng phân quyền `TG` trên từng tài khoản).
- **Khách hàng** mở Telegram Bot, chỉ cần **gửi trực tiếp địa chỉ email** (ví dụ: `coulsonamylee2331@outlook.com`) vào khung chat — **không cần đăng nhập Microsoft lại**.
- Nếu tài khoản khả dụng và được cấp quyền: Bot hiển thị ngay các nút **`📥 Inbox`**, **`🛡️ Junk Mail`**, **`🔄 Làm mới`** và **`⬅️ Quay lại`** để xem danh sách thư, phân trang và đọc nội dung chi tiết (kèm mã OTP tự động trích xuất).
- Nếu không tìm thấy hoặc chưa được cấp quyền: Bot thông báo **Không có dữ liệu** (kèm hiển thị sẵn `Telegram ID` của khách hàng để gửi cho Admin nếu cần cấp quyền).

### 2. Khách hàng tự Import dữ liệu riêng
- Trong menu Telegram Bot có nút **`📥 Import dữ liệu`**.
- Mở giao diện nhập liệu bảo mật (`/tg-import?token=...`) ký số `HMAC-SHA256` riêng cho từng `Telegram User ID`, hỗ trợ dán nhiều dòng hoặc tải file `.txt`/`.csv` đúng định dạng hiện có (`email|password|refresh_token|client_id|recovery_email`).
- Dữ liệu khách hàng tự import **chỉ thuộc phạm vi sử dụng của riêng khách hàng đó** (`tg:<telegramUserId>`).
- Thông báo chi tiết số lượng **Thành công (mới)**, **Trùng lặp**, và **Thất bại** ngay trên trang nhập liệu và trong tin nhắn Telegram. Sau khi import xong, khách hàng chỉ cần gửi địa chỉ email vào bot để đọc thư ngay.

### 3. Đồng bộ dữ liệu thống nhất & Chống mất dữ liệu khi Redeploy
- Website và Telegram Bot dùng chung **duy nhất một bộ lưu trữ** ([src/services/storage.js](src/services/storage.js)) mã hóa **AES-256-GCM**.
- Tự động nhận diện và giữ nguyên toàn bộ dữ liệu đã import từ các phiên bản trước trong `data/mailboxes.json`.
- Tích hợp sẵn đồng bộ **Upstash Redis REST miễn phí** (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` qua HTTPS `fetch` thuần, không cần cài thêm thư viện) giúp dữ liệu và phân quyền **không bao giờ bị mất khi restart hoặc redeploy trên Render Free**.

### 4. Đa ngôn ngữ
- Cả Website và Telegram Bot đều hỗ trợ đầy đủ **Tiếng Việt (`vi`)**, **Tiếng Anh (`en`)**, và **Tiếng Bồ Đào Nha Brazil (`pt-BR`)**.

---

## Cấu trúc thư mục

```text
outlook-token-mail-reader/
├── public/                     # Giao diện Website (3 cột Trắng-Đen + Phân quyền Telegram ID)
├── src/
│   ├── config.js               # Cấu hình hệ thống & chế độ chạy (both | web | bot)
│   ├── server.js               # Express server dùng chung cho Website & Telegram Bot
│   ├── middleware/
│   │   ├── auth.js             # Bảo vệ Admin Website (ADMIN_PASSWORD + Cookie ký số + CSRF)
│   │   └── rateLimit.js        # Giới hạn tần suất yêu cầu theo IP & Telegram User ID
│   ├── routes/
│   │   ├── api.js              # REST API đọc mail, import & gán quyền Telegram User ID
│   │   └── tgImport.js         # Giao diện nhập liệu bảo mật cho khách hàng Telegram (/tg-import)
│   ├── services/
│   │   ├── cryptoBox.js        # Mã hóa AES-256-GCM & chữ ký HMAC-SHA256
│   │   ├── storage.js          # Kho dữ liệu thống nhất (File mã hóa + Upstash Redis REST)
│   │   ├── tokenParser.js      # Phân tích định dạng email|pass|refresh_token|client_id
│   │   ├── oauth.js            # Đổi & xoay vòng access_token / refresh_token
│   │   ├── graphClient.js      # Đọc email qua Microsoft Graph API (HTTPS 443)
│   │   ├── imapClient.js       # Đọc email qua IMAP XOAUTH2 (IMAPS 993)
│   │   ├── mailService.js      # Điều phối đọc mail tự động Graph <-> IMAP
│   │   └── otpExtractor.js     # Trích xuất mã xác minh OTP
│   ├── telegram/
│   │   ├── bot.js              # Tra cứu email trực tiếp, đọc Inbox/Junk & Inline Keyboard
│   │   ├── i18n.js             # Đa ngôn ngữ Bot (VI / EN / PT-BR)
│   │   ├── importSession.js    # Tạo & xác thực phiên nhập liệu bảo mật của khách hàng
│   │   ├── refStore.js         # Lưu tham chiếu ngắn bảo mật theo từng Telegram User ID
│   │   ├── telegramApi.js      # Client gọi Telegram Bot HTTP API
│   │   └── webhookRoute.js     # Xác thực & tiếp nhận Telegram Webhook
│   └── utils/
│       └── logger.js           # Ghi log an toàn (tự che token nhạy cảm)
├── test/                       # Bộ test tự động kiểm tra mã hóa, phân quyền & luồng Bot
├── Dockerfile
├── docker-compose.yml
└── render.yaml                 # Blueprint triển khai nhanh lên Render Free
```

---

## Hướng dẫn cấu hình & Chạy dự án

### Bước 1: Tạo Telegram Bot với `@BotFather`
1. Mở Telegram, nhắn tin cho **[@BotFather](https://t.me/BotFather)** → gửi `/newbot`.
2. Đặt tên hiển thị và username cho bot (kết thúc bằng `bot`).
3. Copy mã **HTTP API Token** điền vào `TELEGRAM_BOT_TOKEN` và username (bỏ `@`) vào `TELEGRAM_BOT_USERNAME`.

### Bước 2: Tạo kho lưu trữ miễn phí không mất dữ liệu khi Redeploy (Khuyến nghị cho Render Free)
1. Đăng ký miễn phí tại [Upstash Console](https://console.upstash.com/) (không cần thẻ tín dụng) → nhấn **Create Database** (Redis).
2. Kéo xuống mục **REST API**, chọn tab **`.env`** (mặc định **Standard / Read-Write**, **không** chọn tab *Read-Only*) và copy 2 giá trị:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN` *(bắt buộc dùng token có quyền ghi Read-Write)*

### Bước 3: Biến môi trường (`.env`)

```bash
cp .env.example .env
```

| Biến môi trường | Mô tả |
| --------------- | ----- |
| `APP_MODE` | `both` (mặc định: chạy cả Website + Bot), `web`, hoặc `bot` |
| `PUBLIC_URL` | Địa chỉ HTTPS của ứng dụng (trên Render tự nhận diện `RENDER_EXTERNAL_URL`) |
| `STORAGE_SECRET` | Khóa bí mật `>= 32` ký tự để mã hóa `AES-256-GCM` & ký token |
| `ADMIN_PASSWORD` | Mật khẩu mở khóa trang Admin Website khi chạy công khai trên Internet |
| `ADMIN_TELEGRAM_IDS` | *(Tùy chọn)* Danh sách Telegram ID của Admin (ngăn cách dấu phẩy) được đọc mọi hòm thư Admin |
| `TELEGRAM_BOT_TOKEN` | Token lấy từ `@BotFather` |
| `TELEGRAM_BOT_USERNAME` | Username của bot (không có `@`) |
| `TELEGRAM_WEBHOOK_SECRET` | Chuỗi bí mật để xác thực header `X-Telegram-Bot-Api-Secret-Token` |
| `TELEGRAM_MODE` | `webhook` (cho Render/HTTPS) hoặc `polling` (khi chạy thử trên máy cá nhân) |
| `UPSTASH_REDIS_REST_URL` | URL Upstash Redis REST giúp giữ nguyên dữ liệu khi restart/redeploy |
| `UPSTASH_REDIS_REST_TOKEN` | Token Upstash Redis REST tương ứng |

### Bước 4: Chạy Local & Kiểm thử

```bash
# Cài đặt thư viện
npm install

# Chạy Website + Bot
npm start

# Chạy thử Bot ở máy cá nhân bằng chế độ polling (không cần HTTPS)
TELEGRAM_MODE=polling npm start

# Chạy bộ kiểm thử tự động
npm test
```

---

## Triển khai miễn phí lên Render từ GitHub

1. Đẩy code lên GitHub:
   ```bash
   git add .
   git commit -m "Update Telegram Bot for direct email lookup and customer self-import"
   git push
   ```
2. Vào [Render Dashboard](https://dashboard.render.com) → **New +** → **Blueprint** (hoặc **Web Service**) → chọn repo `PXT-01/docmail`.
3. Điền các biến môi trường:
   - `ADMIN_PASSWORD` *(mật khẩu quản trị Website của bạn)*
   - `TELEGRAM_BOT_TOKEN` & `TELEGRAM_BOT_USERNAME`
   - `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` *(để dữ liệu không bao giờ mất khi redeploy)*
   - `STORAGE_SECRET` & `TELEGRAM_WEBHOOK_SECRET` *(nếu dùng Blueprint `render.yaml`, Render sẽ tự sinh sẵn)*
4. Sau khi Deploy xong:
   - Hệ thống tự động lấy `RENDER_EXTERNAL_URL` và đăng ký Telegram Webhook tại `https://<ten-app>.onrender.com/telegram/webhook`.
   - Mở `https://<ten-app>.onrender.com`, đăng nhập bằng `ADMIN_PASSWORD`, import tài khoản và bấm biểu tượng **Phân quyền Telegram** trên tài khoản để điền `Telegram User ID` của khách hàng.
   - Khách hàng mở Telegram Bot, gửi địa chỉ email vào chat là đọc được ngay **Inbox / Junk Mail**!

### Lưu ý vận hành Production trên Render Free
- **Giữ cố định `STORAGE_SECRET`**: Mọi token lưu trên Upstash Redis được mã hóa bằng `STORAGE_SECRET`. Không thay đổi giá trị biến này sau khi đã import dữ liệu để tránh không giải mã được dữ liệu cũ.
- **Trạng thái ngủ (Cold Start) của Render Free**: Gói miễn phí của Render sẽ tạm ngủ sau 15 phút không có truy cập (tin nhắn đầu tiên đánh thức bot có thể mất ~15–20 giây, các thao tác sau đó phản hồi tức thì). Nếu muốn bot luôn phản hồi dưới 1 giây 24/7, bạn có thể dùng dịch vụ miễn phí như [cron-job.org](https://cron-job.org) hoặc UptimeRobot gọi `GET https://<ten-app>.onrender.com/api/health` mỗi 10–14 phút.
- **Nếu mạng hosting chặn cổng IMAP `993`**: Đặt `IMAP_ENABLED=false` để hệ thống chỉ chạy thuần qua Microsoft Graph API (`HTTPS 443`).
