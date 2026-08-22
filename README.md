# ⚡ Network Logger (Chrome Extension V2.0)

> Tiện ích mở rộng Google Chrome (Manifest V3) dạng **Side Panel** chuyên dụng để theo dõi, ghi log và phân tích toàn diện lưu lượng mạng (**Fetch / XHR**), hỗ trợ bắt đầy đủ request payload, response body, theo dõi multi-tab và phục hồi nội dung trang popup / about:blank.

---

## 🌟 Tính Năng Nổi Bật (Key Features)

- **⚡ Bắt trọn gói Fetch & XHR (Chrome Debugger API):**
  - Tự động gắn debugger theo tab để lắng nghe các sự kiện mạng mức thấp thông qua Chrome DevTools Protocol (`Network.requestWillBeSent`, `Network.responseReceived`, `Network.loadingFinished`,...).
  - Thu thập đầy đủ Request Headers, Response Headers, Query Parameters.
  - Lấy toàn bộ **Request Payload / Post Data** (hỗ trợ cả payload lớn thông qua `Network.getRequestPostData`).
  - Lấy toàn bộ **Response Body** (tự động giải mã UTF-8 từ Base64, format JSON trực quan, có cơ chế giới hạn dung lượng chống tràn bộ nhớ).

- **🪟 Theo dõi Đa Tab & Popup (Multi-tab & Popup Tracking):**
  - Tự động phát hiện và liên kết các popup tab, tab con được mở từ trang chính (`window.open` hoặc điều hướng thẻ `target="_blank"`).
  - Duy trì session chung giữa tab gốc và các tab con/popup liên quan.
  - **Lưu và phục hồi trang Popup / about:blank:** Chụp snapshot DOM HTML của các popup mở nhanh rồi đóng, cho phép mở lại thành tab độc lập để debug.
  - Giữ lại lịch sử của các tab đã đóng (`archived tabs`), không làm mất log khi popup tự đóng.

- **📑 Phân tách Lịch sử Trang (Multi-Page Navigation History):**
  - Đánh số và phân tách request theo từng lần chuyển trang (`Page #1`, `Page #2`,...).
  - Hiển thị mờ các request của trang trước đó giúp phân biệt rõ ràng trạng thái hiện tại.

- **🎨 Giao diện Side Panel Dark-Mode hiện đại:**
  - Tích hợp trực tiếp vào Chrome Side Panel, tiện dụng khi vừa thao tác web vừa soi log.
  - **Tìm kiếm Real-time:** Tìm nhanh theo URL, HTTP Method, HTTP Status Code, Type, nội dung Payload hoặc Response Body.
  - **Bộ lọc nhanh (Quick Filters):** `All`, `Fetch`, `XHR`, `Has Payload`, `Has Response`, `Errors`.
  - **Modal Chi Tiết:** Xem chi tiết Request/Response Headers dạng bảng, Payload và Response với tính năng định dạng JSON và nút Copy nhanh 1-click.

- **💾 Lưu trữ & Xuất Dữ liệu (Export & Persistence):**
  - Tự động đồng bộ và lưu trạng thái vào `chrome.storage.local`.
  - Xuất toàn bộ log mạng của phiên làm việc ra file `.json` đầy đủ metadata chỉ với 1 cú click.

---

## 📂 Cấu Trúc Dự Án (Project Structure)

```text
├── manifest.json         # Khai báo extension Manifest V3, quyền hạn, Side Panel & Background Service Worker
├── background.js        # Service worker quản lý debugger session, multi-tab routing, bắt payload & response
├── sidepanel.html       # Giao diện Side Panel (Dark Theme, thanh công cụ, danh sách request, modal chi tiết)
├── sidepanel.js         # Logic giao diện Side Panel, polling log, bộ lọc, tìm kiếm, export JSON
├── .gitignore           # Bỏ qua các file log export và file tạm hệ thống
└── README.md            # Tài liệu hướng dẫn sử dụng & mô tả kỹ thuật
```

---

## 🚀 Hướng Dẫn Cài Đặt (Installation)

Dự án không yêu cầu build hay cài đặt dependencies (`npm`/`node`). Bạn có thể nạp trực tiếp vào trình duyệt:

1. **Tải hoặc Clone mã nguồn:**
   ```bash
   git clone https://github.com/NguyenHoangPhuong275/Network.git
   ```
2. Mở trình duyệt Chromium (Google Chrome, Brave, Microsoft Edge, Cốc Cốc,...).
3. Truy cập vào trang quản lý tiện ích mở rộng:
   - Chrome: `chrome://extensions`
   - Edge: `edge://extensions`
   - Brave: `brave://extensions`
4. Bật chế độ nhà phát triển (**Developer mode**) ở góc trên bên phải.
5. Nhấn nút **Tải tiện ích đã giải nén (Load unpacked)** và chọn thư mục `Network`.
6. Biểu tượng **Network Logger** sẽ xuất hiện trên thanh công cụ trình duyệt.

---

## 📖 Hướng Dẫn Sử Dụng (Usage)

1. Nhấp vào icon **Network Logger** trên thanh công cụ (hoặc mở menu Side Panel) để mở giao diện Side Panel.
2. Tiện ích sẽ tự động gắn debugger vào tab đang hoạt động và bắt đầu ghi nhận các request `Fetch` / `XHR`.
3. **Thao tác trên Side Panel:**
   - **Tìm kiếm:** Gõ từ khóa vào ô tìm kiếm để lọc URL, method, mã lỗi, payload,...
   - **Bộ lọc:** Bấm vào các nút `Fetch`, `XHR`, `Has Payload`, `Has Response`, `Errors` để lọc nhanh.
   - **Xem chi tiết:** Nhấp vào bất kỳ dòng request nào để mở Modal chi tiết gồm các tab:
     - *General:* Thông tin tổng quan (URL, Method, Status, Protocol, Remote IP, Tab/Page ID).
     - *Request Headers / Response Headers:* Toàn bộ header dạng bảng.
     - *Payload:* Nội dung dữ liệu gửi đi (kèm nút Copy).
     - *Response:* Nội dung phản hồi từ server (kèm nút Copy).
     - *Initiator:* Nguồn gọi request (call stack/script).
   - **Phần Popup / Blank Pages:** Nếu trang có mở popup hoặc `about:blank`, danh sách popup sẽ hiển thị ở trên cùng với nút `Open Tab` để mở lại nội dung DOM đã lưu.
   - **Export:** Nhấn `📥 Export` để tải xuống file JSON chứa toàn bộ dữ liệu phiên làm việc.
   - **Clear:** Nhấn `🗑 Clear` để xóa sạch log của phiên hiện tại.

---

## 🔒 Chi Tiết Quyền Hạn (Permissions)

Trong [manifest.json](file:///d:/Project/Network/manifest.json):

| Quyền | Mục đích sử dụng |
| :--- | :--- |
| `sidePanel` | Hiển thị giao diện điều khiển và xem log trực tiếp trong Side Panel |
| `debugger` | Kết nối Chrome DevTools Protocol để bắt đầy đủ payload, body, headers và WebSocket |
| `tabs` | Quản lý, theo dõi và mở các tab/popup mới |
| `storage` | Lưu trữ tạm thời trạng thái session vào `chrome.storage.local` |
| `webNavigation` | Theo dõi sự kiện điều hướng và liên kết tab con với tab cha |
| `downloads` | Hỗ trợ lưu trữ file log export |
| `clipboardWrite` | Sao chép nhanh payload và response vào Clipboard |
| `<all_urls>` | Cho phép theo dõi mạng trên mọi trang web khi người dùng kích hoạt |

---

## 📄 Cấu Trúc File Export JSON

Khi bấm nút **Export**, hệ thống sẽ xuất ra file có định dạng:

```json
{
  "exportedAt": "2026-08-23T00:00:00.000Z",
  "sessionId": 1,
  "rootTabId": 123456,
  "totalRequests": 25,
  "tabs": [ ... ],
  "latestPageByTab": { ... },
  "pageHistory": [ ... ],
  "popupCaptures": [ ... ],
  "requests": [
    {
      "id": "1234.1",
      "method": "POST",
      "url": "https://api.example.com/data",
      "status": 200,
      "type": "Fetch",
      "postData": "{ ... }",
      "responseBody": "{ ... }",
      "requestHeaders": { ... },
      "responseHeaders": { ... },
      "time": 1774800000000
    }
  ]
}
```

---

## 👨‍💻 Tác giả

- **GitHub:** [@NguyenHoangPhuong275](https://github.com/NguyenHoangPhuong275)
- **Repository:** [NguyenHoangPhuong275/Network](https://github.com/NguyenHoangPhuong275/Network)
