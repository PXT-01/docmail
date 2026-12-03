# Outlook / Hotmail Token Webmail Reader

Ứng dụng webmail tự host giúp **import chuỗi OAuth2 Refresh Token** của tài khoản Hotmail / Outlook / Live và tự động tạo thành giao diện hòm thư 3 cột để đọc email, duyệt thư mục, tìm kiếm thư, tải tệp đính kèm và trích xuất mã OTP xác minh.

## Tính năng chính

- **Import linh hoạt (Bulk & File `.txt`/`.csv`)**: Tự động nhận diện các định dạng phổ biến:
  - `email|password|refresh_token|client_id`
  - `email|password|refresh_token|client_id|recovery_email`
  - `email|refresh_token|client_id`
  - `email|password|refresh_token` (tự động dùng `client_id` mặc định của Thunderbird `9e5f94bc-e8a4-4e73-b8be-63364c29d753`)
- **Đa giao thức OAuth2 tự động (Auto Fallback)**:
  - Tự động đổi `refresh_token` lấy `access_token` qua Microsoft OAuth2 (`/consumers/oauth2/v2.0/token`, `/common/oauth2/v2.0/token`, `login.live.com`).
  - Tự động phát hiện scope được cấp và chọn **IMAP XOAUTH2** (`outlook.office365.com:993`) hoặc **Microsoft Graph API** (`graph.microsoft.com/v1.0/me`), có cơ chế fallback qua lại và tự lưu `refresh_token` mới nếu Microsoft xoay vòng token.
- **Đa ngôn ngữ (Tiếng Việt / English / Português Brasil)**:
  - Chuyển đổi ngôn ngữ tức thì ngay trên thanh công cụ (`VI` · `EN` · `PT-BR`), tự động lưu ngôn ngữ đã chọn và định dạng ngày/giờ theo đúng locale.
- **Lưu lịch sử trên máy người dùng & Giữ nguyên tài khoản cũ**:
  - Mọi tài khoản đã import đều được lưu bền vững vào `data/mailboxes.json` trên máy — khi import tài khoản mới, **tài khoản cũ vẫn giữ nguyên** để bạn bấm chuyển đổi 1 chạm ở cột trái.
  - Trình duyệt cũng tự lưu **Lịch sử truy cập & đọc thư** trong `localStorage` (tab **Lịch sử**, tài khoản mở gần nhất, trạng thái đã đọc, ngôn ngữ & giao diện).
- **Đường dẫn riêng theo tên email (`http://127.0.0.1:3000/<email>`)**:
  - Sau khi import, tự động tạo đường dẫn trực tiếp theo đúng tên email, ví dụ: `http://127.0.0.1:3000/JacquesLucetta369@outlook.com`.
  - Lần sau truy cập thẳng đường dẫn đó là vào luôn hòm thư (không phân biệt chữ hoa/thường), kèm nút **Copy link** và **Copy tất cả link** 1 chạm.
- **Giao diện Trắng – Đen tối giản (Swiss Monochrome, 3 cột cân đối)**:
  - Nền trắng sạch, chữ đen tương phản cao, đường viền 1px sắc nét (có nút đảo ngược sang chế độ **Đen – Trắng** ngay trên thanh trên cùng).
  - **Cột 1 (Tài khoản & Lịch sử)**: Chuyển tài khoản 1 chạm, xem lịch sử đọc thư cục bộ, copy link nhanh, xóa từng tài khoản riêng lẻ.
  - **Cột 2 (Hộp thư đến)**: Nút **Làm mới** / **Xóa hết**, bộ đếm tổng thư, lọc nhanh, tự động làm mới mỗi 5 giây.
  - **Cột 3 (Khung đọc thư)**: Hiển thị HTML an toàn trong `<iframe>` sandbox, chuyển chế độ Văn bản thuần, tải tệp đính kèm, và thanh **Copy mã OTP 1 chạm** ([otpExtractor.js](src/services/otpExtractor.js)).
- **Bảo mật dữ liệu cục bộ**:
  - Lưu trữ tại `./data/mailboxes.json` (đã nằm trong `.gitignore`), hỗ trợ mã hóa AES-256-GCM khi thiết lập biến môi trường `STORAGE_SECRET`.

---

## Yêu cầu hệ thống

- **Node.js >= 18** (khuyến nghị Node.js 20 LTS)
- Hoặc **Docker / Docker Compose**

---

## Cài đặt & Chạy local

```bash
# 1. Cài đặt dependencies
npm install

# 2. (Tùy chọn) Tạo file cấu hình .env
cp .env.example .env

# 3. Chạy server
npm start
```

Mở trình duyệt tại: **http://127.0.0.1:3000**

Chạy ở chế độ phát triển (tự reload khi sửa code):

```bash
npm run dev
```

Chạy unit test:

```bash
npm test
```

---

## Chạy bằng Docker

```bash
docker compose up -d --build
```

Sau đó truy cập **http://localhost:3000**. Dữ liệu hòm thư được lưu bền vững trong thư mục `./data`.

---

## Cấu trúc thư mục

```text
outlook-token-mail-reader/
├── public/
│   ├── index.html          # Giao diện Webmail 3 cột & Modal Import
│   ├── styles.css          # Giao diện Dark / Light mode responsive
│   └── app.js              # Logic frontend SPA (ES Modules)
├── src/
│   ├── config.js           # Biến môi trường & cấu hình mặc định
│   ├── server.js           # Express server & static hosting
│   ├── routes/
│   │   └── api.js          # REST API quản lý hòm thư & đọc email
│   └── services/
│       ├── tokenParser.js  # Phân tích cú pháp chuỗi token nhiều định dạng
│       ├── storage.js      # Lưu JSON cục bộ + mã hóa AES-256-GCM tùy chọn
│       ├── oauth.js        # Đổi refresh_token -> access_token + cache & rotation
│       ├── imapClient.js   # Đọc email qua IMAP XOAUTH2 (imapflow + mailparser)
│       ├── graphClient.js  # Đọc email qua Microsoft Graph API
│       ├── mailService.js  # Tự động chọn & fallback giữa IMAP và Graph
│       └── otpExtractor.js # Trích xuất mã OTP từ tiêu đề & nội dung thư
├── test/
│   └── tokenParser.test.js # Unit tests cho parser & OTP extractor
├── .env.example
├── Dockerfile
└── docker-compose.yml
```

---

## REST API

| Method | Endpoint | Mô tả |
| ------ | -------- | ----- |
| `GET` | `/api/mailboxes` | Lấy danh sách hòm thư đã import |
| `GET` | `/api/mailboxes/by-email/:email` | Tra cứu hòm thư đã lưu theo địa chỉ email (cho route `/:email`) |
| `POST` | `/api/mailboxes/preview` | Kiểm tra trước chuỗi token trước khi lưu |
| `POST` | `/api/mailboxes/connect` | Import + xác thực OAuth2 + trả về full hòm thư ngay lập tức |
| `POST` | `/api/mailboxes/import` | Import 1 hoặc nhiều tài khoản (`{ "rawText": "..." }`) |
| `POST` | `/api/mailboxes/check-all` | Kiểm tra trạng thái Live/Error hàng loạt |
| `GET` | `/api/mailboxes/export` | Xuất danh sách tài khoản ra file `.txt` |
| `DELETE` | `/api/mailboxes` | Xóa hết toàn bộ tài khoản đã import |
| `DELETE` | `/api/mailboxes/:id` | Xóa 1 hòm thư |
| `POST` | `/api/mailboxes/:id/check` | Kiểm tra kết nối 1 hòm thư |
| `GET` | `/api/mailboxes/:id/folders` | Lấy danh sách thư mục (`Inbox`, `Junk`...) |
| `GET` | `/api/mailboxes/:id/messages` | Danh sách email (`?folder=all&all=true` để tải full hòm thư) |
| `GET` | `/api/mailboxes/:id/messages/:messageId` | Đọc chi tiết email (HTML, text, OTP, attachments) |
| `GET` | `/api/mailboxes/:id/messages/:messageId/attachments/:attachmentId` | Tải tệp đính kèm |

---

## Lưu ý bảo mật

- **Không bao giờ commit** thư mục `data/` hoặc file `.env` lên Git công khai vì chúng chứa `refresh_token` thật.
- Nên đặt `STORAGE_SECRET` trong `.env` (chuỗi ngẫu nhiên dài >= 32 ký tự) để mã hóa token bằng **AES-256-GCM** trên đĩa.
- Nếu triển khai lên VPS public, hãy đặt ứng dụng sau reverse proxy (Nginx / Caddy) kèm HTTPS và Basic Auth.
