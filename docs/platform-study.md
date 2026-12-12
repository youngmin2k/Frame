# Frame · Khả năng chuyển nền tảng

Mốc kiểm tra tháng 12/2026. Bản đã kiểm chứng dùng Windows x64, Tauri và WebView2. Máy thử không có Linux, WSL hoặc macOS. Bài Node mô phỏng navigator.platform chỉ kiểm tra lệnh công bố ra renderer, không chứng minh build hay chạy được trên hệ điều hành khác.

| Phần | Windows | Cần kiểm tra trước khi chuyển |
|---|---|---|
| Board và dữ liệu | Rust, ZIP, scene v1, thay file cùng ổ, kiểm tra định danh Win32 | Có nhánh Unix dùng inode và ctime. Thử tên phân biệt hoa thường, đường dẫn Unicode, quyền sandbox, file chỉ đọc, dialog Save As, Recovery, symlink, cách đo dung lượng trống |
| Canvas, clipboard | WebView2 nhận đường dẫn khi kéo từ Explorer, clipboard-win xử lý HTML và định dạng riêng | WKWebView hoặc WebKitGTK, quyền file, drop Tauri, text và ảnh arboard. Clipboard JSON trên Unix cần đối chiếu vòng copy qua lại và giữ chặn đường dẫn ngoài phạm vi |
| Video, web | WebView2, COM, lấy frame từ webview phụ. Có trình phát HTML cho file | Dùng video và ảnh local trước, kiểm tra H.264, HEVC, WebM và codec GStreamer hoặc AVFoundation. Mở nguồn web bằng trình duyệt tới khi có trình phát đã thử nghiệm |
| PDF, OCR, tách nền | Windows.Data.Pdf, Media.Ocr, ONNX Runtime tải riêng | Đánh giá PDFKit hoặc PDFium và giấy phép phân phối. Vision hoặc OCR local có cài ngôn ngữ. Chọn runtime ONNX đúng kiến trúc, không đóng model sẵn |
| Cửa sổ | Always on top, bộ chọn file rfd, eyedropper, click-through và đường thoát Win32 | Thử pin và focus dialog. Tắt xuyên chuột và lấy màu toàn hệ thống khi thiếu phím nóng, tray hoặc quyền chia sẻ màn hình. Kiểm tra Wayland riêng |
| Cài đặt | Icon và association Windows, bộ cập nhật GitHub, setup và portable | macOS cần bundle ID ổn định, ký Developer ID, notarization, UTI và cập nhật đã ký. Linux cần MIME, desktop entry và chọn AppImage hoặc gói hệ thống. Tách asset theo hệ và kiến trúc trước khi cho phép Update |

## Lộ trình kiểm chứng

1. Giữ bộ đọc ghi và renderer chung. Chỉ công bố các tính năng có adapter tương ứng. Kiểm tra danh sách đó trong `tests/platform.test.cjs`. Máy khác chưa có quyền sử dụng các lệnh Windows trong Rust dù thay user agent.
2. Trên runner Linux có WebKitGTK và desktop thật, thử cargo check, sửa các chỗ gọi API riêng Windows, chạy test Rust rồi mở bộ mẫu trong `scripts/bench/fixtures.py`. Tránh dùng trực tiếp harness Windows vì nó kiểm tra .exe, cờ khởi động và profile WebView2.
3. Trao đổi bản sao giữa hai máy, mở, sửa, Undo, lưu và mở lại. So SHA-256 media, nội dung Unicode, crop, màu, group, loop, thứ tự lớp và Section thu gọn. Tạo bản sao riêng nếu thiếu kiểu thẻ. Lặp lại với macOS nếu có máy.
4. Ước lượng ký, đóng gói và cập nhật sau khi biết phần native phải thay và đã có thiết bị kiểm chứng. Chưa bật mục tiêu phân phối hoặc tạo tag.

## Electron cũ

Electron dùng `preload.js` và IPC riêng. Hai bản dùng chung nhiều thành phần renderer như pan, zoom, note, công cụ vẽ và định dạng giao diện. Bản Electron có chọn file, lưu, copy, paste, mở link và trình phát TikTok riêng. Cầu nối cũ thiếu API kiểm tra revision khi ghi, quản lý bản nháp từng tab, Versions, Prepare for sharing, Library, OCR native, điều khiển overlay và bộ cập nhật Windows mới. Kiểm tra giao diện qua Electron chỉ xác nhận phần renderer được đo. Chưa dùng Electron để thay thế Tauri trên nền tảng khác.
