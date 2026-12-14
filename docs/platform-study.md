# Frame · Khả năng chuyển nền tảng

Mốc kiểm tra tháng 12/2026. Bản phát hành hiện dùng Windows x64, Tauri và WebView2. Bài chuyển máy tại `aee00d9` đã build và chạy Tauri trên Ubuntu 24.04 x64, WebKitGTK và Xvfb giữa hai máy ảo Windows riêng. Bản thử thay phần khởi động và đường dẫn profile, tắt tối ưu hóa Rust để giảm thời gian biên dịch. Chưa thử desktop Linux vật lý hoặc bộ cài Linux. [Đợt kiểm tra chuyển máy](https://github.com/youngmin2k/Frame/actions/runs/49088933591)

Linux đọc đủ sáu thẻ, giải mã ảnh, di chuyển ảnh, Undo, Redo, lưu crop và hai note vào một bản sao, sau đó mở lại. Windows đọc đủ tám thẻ, phát video và kiểm tra lại PDF cùng mô hình OBJ có texture. Cả bảy tài nguyên giữ nguyên SHA-256. Phép thử chỉ xác nhận luồng dữ liệu và các thao tác này. Chưa xác nhận phát video, render PDF hoặc 3D trên Linux.

Lượt kiểm tra tại `f1a33cf` chạy WebKitGTK trong không gian mạng Linux riêng, chỉ có loopback. Bản sao sau khi chỉnh mở lại được trong môi trường này và giữ nguyên SHA-256 của cả bảy tài nguyên. Runner Windows khác mở được cả bản gốc và bản đã sửa trong profile sạch. [Kết quả chuyển máy qua Ubuntu offline](https://github.com/youngmin2k/Frame/actions/runs/49383170132)

Lượt tại `ab4c299` chạy Tauri native `aarch64-apple-darwin` với WKWebView trên macOS 15.8.3. Editor mở 6 thẻ từ board Windows, giải mã ảnh, di chuyển ảnh, Undo/Redo, rồi lưu và mở lại bản sao 8 thẻ. Đã đối chiếu đủ 7 tài nguyên byte một, thứ tự thẻ gốc, crop, vị trí ảnh, URL nguồn, nhóm note Unicode và Section thu gọn. Mã SHA-256 của bản gốc là `684adc424ced33ada1319206dbcde3b0d0165d7132f68bbc7ba98da7dd44c64d`, bản sau khi lưu trên macOS là `c47213840618f1232d521590091ff3fae4a603293af98b547abe274459f898e5`. Windows runner thứ hai mở cả hai gói với profile sạch, phát video, lật trang PDF và đọc texture của mô hình OBJ. [Workflow Windows → macOS → Windows](https://github.com/youngmin2k/Frame/actions/runs/49398915187)

Lượt QA chi tiết trên macOS dùng lại đúng board Windows đã xác minh. MP4 H.264 1.920 × 1.080, dài 6 giây, qua phát khi chọn, tắt âm mặc định, pause, tua khi dừng, phát tiếp, quay lại đầu loop 5–85% và dừng khi bỏ chọn. Fixture H.264 không có track âm thanh. Lượt đầu phát hiện bộ nạp bỏ sót file phụ của OBJ ở đường dẫn tuyệt đối kiểu Unix. Sau sửa tại `d7333ef`, canvas vẽ được 1.211 pixel màu cam của texture, nút zoom đổi hình dựng và điều khiển Orbit bật/tắt được. PDF giữ dạng tệp đính kèm, phần dựng trang chưa có adapter macOS. Board sau khi chỉnh vẫn mở được 8 thẻ và khớp SHA-256 của cả 7 tài nguyên. [Lượt tái hiện](https://github.com/youngmin2k/Frame/actions/runs/49402519484) · [Lượt kiểm tra sau sửa](https://github.com/youngmin2k/Frame/actions/runs/49403797371)

WebKitGTK 2.52.6 trên Ubuntu báo lỗi media 4 với nguồn video `asset:` dù GStreamer có decoder H.264. Tại `620d641`, Frame chuyển audio và video local trên Linux sang HTTP loopback có chữ ký, kiểm tra quyền mở file và trả từng byte range. Bản native biên dịch được. WebView qua các kiểm tra HEAD, phản hồi 206 và 416, cùng phản hồi 404 cho đường dẫn sai chữ ký. Video đọc tới trạng thái có dữ liệu khung hiện tại, nhưng thời gian dừng ở 0,30 giây trong lượt Xvfb. Lượt này chưa đi tiếp đến kiểm tra OBJ và lưu lại bản sao. [Lỗi với nguồn cũ](https://github.com/youngmin2k/Frame/actions/runs/49405150993) · [Lượt với nguồn loopback](https://github.com/youngmin2k/Frame/actions/runs/49407395040)

Lượt `4c850be` cấu hình GStreamer dùng sink âm thanh giả và dựng video bằng phần mềm trong Xvfb. WebKitGTK offline qua phát, pause, tua, loop 5–85% và dừng khi bỏ chọn với MP4 H.264 1.920 × 1.080 dài 6 giây. OBJ vẽ được 1.211 pixel màu cam của texture, đổi hình khi zoom và qua bật/tắt Orbit. PDF giữ dạng tệp đính kèm. Lưu và mở lại 8 thẻ, giữ SHA-256 của cả 7 tài nguyên và thứ tự nguồn thẻ gốc. Bản Windows dùng profile sạch mở lại đúng gói có SHA-256 `61e4529b9c354048bb527df625ceec0d324e3f38afbeb8947895c6461fa46f81` với 8 thẻ và 7 tài nguyên. Phạm vi phép thử chưa gồm nghe âm thanh thật hoặc tăng tốc video trên desktop Linux. [Kết quả Ubuntu offline](https://github.com/youngmin2k/Frame/actions/runs/49408440906)

Mốc tiếp theo cho Linux là chạy bản thường trên cả Wayland và X11, kiểm tra file dialog, đường dẫn, codec, clipboard và lưu khi tắt ứng dụng. Có thể thử gói cục bộ với MIME `.frame` sau bước này. Trước khi phân phối cần xác định cách ký gói, xác minh nguồn cập nhật theo kiến trúc và xử lý rollback. Giữ updater Windows tách riêng.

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
2. Dùng `scripts/bench/exchange.py edit` với WebKitGTK cho phép thử chuyển máy. Tiếp tục kiểm tra bản không gắn công cụ đo và bộ test Rust trên desktop Linux thật.
3. Giữ bài chuyển file Windows, Ubuntu và macOS trong QA. Kiểm tra thêm codec, dialog native, clipboard và các trình xem media tại từng nền tảng trước khi công bố hỗ trợ.
4. Ước lượng ký, đóng gói và cập nhật sau khi biết phần native phải thay và đã có thiết bị kiểm chứng. Chưa bật mục tiêu phân phối hoặc tạo tag.

## Electron cũ

Electron dùng `preload.js` và IPC riêng. Hai bản dùng chung nhiều thành phần renderer như pan, zoom, note, công cụ vẽ và định dạng giao diện. Bản Electron có chọn file, lưu, copy, paste, mở link và trình phát TikTok riêng. Cầu nối cũ thiếu API kiểm tra revision khi ghi, quản lý bản nháp từng tab, Versions, Prepare for sharing, Library, OCR native, điều khiển overlay và bộ cập nhật Windows mới. Kiểm tra giao diện qua Electron chỉ xác nhận phần renderer được đo. Chưa dùng Electron để thay thế Tauri trên nền tảng khác.
