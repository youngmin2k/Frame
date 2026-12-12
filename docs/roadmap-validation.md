# Frame · Kiểm chứng thay đổi

## F08–F11 · Chia sẻ và PureRef

- Đã thử 100 ảnh qua Tauri, mở và đóng Prepare for sharing, so sánh dữ liệu trước và sau, từ chối URL .test ở cả bước kiểm tra và tải. Rust dùng máy chủ thử nội bộ tách khỏi client sản phẩm để kiểm tra truyền byte, phản hồi 206, MIME sai, trùng nội dung và hủy. Giao diện dùng cầu nối mô phỏng tại 800 × 650 và 520 × 440, gồm lỗi tải và thay link. Hai lượt truyền đồng thời. Pause chờ lượt hiện tại, đóng sẽ hủy hàng đợi và thu hồi nguồn tạm. Đường dẫn tệp giống nhau dùng chung tài nguyên. Các lượt tải cùng loại có SHA-256 giống nhau dùng chung tệp tạm. Chưa gộp hai tệp local khác đường dẫn.
- Lượt native trên board 1.072.236.351 byte gồm 624 JPEG, 16 MP4. Lưu mới 5.213,5 ms, ghi đè có lịch sử lần đầu 4.063,9 ms, lần hai 1.410,6 ms. Lịch sử tăng từ 1.076.154.980 lên 1.076.273.810 byte. Tệp tạm cần chỗ cho cả board mới và vùng lịch sử có thể cần thêm chỗ cho bản cũ. So khớp SHA-256 cả 640 thẻ. Đây là một lượt, chưa kết luận tốc độ trung bình. Mẫu FBX thiếu texture đã thử xóa thư mục gốc trước khi mở lại. Chưa thử chia sẻ qua máy vật lý thứ hai mất mạng, phụ đề rời hay mọi nhà cung cấp link.
- [PureRef-format](https://github.com/FyorDev/PureRef-format) có giấy phép MIT, mô tả 1.10/1.11. Mẫu Qt tự tạo kiểm tra PNG dùng chung, nguồn liên kết, note bị bỏ qua, thứ tự lớp, lật, xoay, crop, file bị cắt và bảo toàn byte nguồn. Không kiểm chứng nhóm lồng nhau. [Khảo sát 2.1](https://github.com/Vacyyyy/pur-2-file-format) mô tả định dạng dùng SQLite và các trường Qt, ghi rõ 2.0, ảnh liên kết và một số kiểu sắp thứ tự chưa được xác minh. Chưa thấy giấy phép tại thời điểm kiểm tra. Không đưa mã hoặc fixture đó vào Frame. Chỉ cân nhắc hỗ trợ sau khi có mẫu được phép dùng và bộ đối chiếu với PureRef thật.

## Mốc đối chiếu e8ba216

Ngày 12/12/2026, chạy `python -B scripts/bench/run.py --full --fit-all --repeat 3 --timeout 300` sau khi build UI. Dữ liệu tổng hợp trong hồ sơ riêng, canvas 1120 × 694, WebView2 158, i7-14700KF, RTX 4070 SUPER. Mỗi ô là trung vị của ba lượt. Đơn vị ms, riêng bộ nhớ là đỉnh private bytes tính theo MiB của cả cây tiến trình. Pan và zoom dùng trung vị các p95 từng lượt. Mở đo đến callback thứ hai, không đại diện cho mọi pixel đã hiện.

| Board | Mở | Ảnh trong vùng nhìn sẵn sàng¹ | Lưu | Pan p95 | Zoom p95 | Fit All đủ kích thước | Bộ nhớ |
|---|---:|---:|---:|---:|---:|---:|---:|
| 100 ảnh | 53,4 | 86,2 | 19,5 | 16,8 | 16,8 | — | 307 |
| 500 ảnh | 149 | 215 | 77,8 | 16,8 | 16,8 | — | 388 |
| 1.000 ảnh | 273 | 319 | 145 | 16,8 | 16,8 | — | 398 |
| 5.000 ảnh | 1.314 | 1.348 | 448 | 16,8 | 16,8 | 2.688 | 615 |
| 10.000 ảnh | 2.833 | 2.838 | 875 | 16,8 | 16,8 | 6.010 | 741 |
| 624 ảnh Full HD và 16 video | 598 | 922 | 2.889 | 16,9 | 16,9 | — | 1.050 |
| 125 ảnh, PDF, OBJ, MP4 | 62 | 155 | 22 | 16,8 | 16,8 | — | 556 |

¹ Mốc visibleReady chờ toàn bộ ảnh trong khung ban đầu có naturalWidth. Chưa đo riêng pixel đầu, GPU, ổ tạm hay mở nguội sau khi xóa cache hệ điều hành. Không so số liệu này với audit cũ như thể máy và tải hệ thống giống hệt.

16 video 1080p khởi động nhóm trong 865,5 ms, bỏ 4/3.603 khung, bộ nhớ 1.014 MiB. Bốn clip 4K mất 131,4 ms, bỏ 4/930 khung, bộ nhớ 1.038 MiB. Đây là mẫu ngắn.

## F04 và F05 · Lưu an toàn

- Khi mở, bản Windows ghi nhận định danh và metadata file trước và sau đọc. Lưu kiểm tra lại trước khi đóng gói và dưới khóa liên tiến trình ngay trước khi thay tệp. Đổi tên, thay file cùng kích thước và thời gian sửa, thay file trong lúc đóng gói, tạo trùng đích mới và hai lượt ghi đồng thời có kiểm thử Rust.
- Tệp tạm ở cùng thư mục với đích. Ước lượng chỗ trống cho tất cả tài nguyên kể cả texture và manifest. Sau khi sync, kiểm tra lại thư mục ZIP và đọc manifest tới cuối. Không đọc lại toàn bộ media trên mỗi lần Save. Trường hợp không đo được dung lượng vẫn xử lý lỗi ghi thực tế.
- Chạy native `--cases 100 mixed large`. Đã thử xung đột qua cầu nối Tauri, chọn Keep editing, kiểm tra trạng thái chưa lưu và đọc lại bản trên đĩa. Đối chiếu SHA-256, thứ tự và hình học trên 100, 128 và 640 thẻ, có PDF, 3D, video, loop và note. Kiểm tra bố cục thông báo tại 520 × 440.
- Khóa điều phối các bản Frame cùng hồ sơ. Không có khóa phân tán với máy khác. Phát hiện chỉnh sửa ngoài dựa trên thông tin hệ thống tệp, không đảm bảo với nhà cung cấp đồng bộ có metadata không ổn định hoặc cập nhật bên ngoài đúng lúc thay file. Lỗi thiếu đĩa được mô phỏng qua kiểm thử hạn mức, chưa làm đầy ổ thật.

## F06 và F07 · Versions & storage

- Bản cũ được đọc trước khi thay file. Trên Windows, giữ tay cầm file cũ mở trong khi thay có thể gây lỗi Access denied. Kiểm thử ghi đè, tắt lịch sử, ghim, loại mốc cũ, dùng lại media, thay đổi nội dung khối, mở bản sao và xác minh SHA-256. Nếu bước thay tệp cuối cùng thất bại, lịch sử có thể còn một mốc trùng với file gốc.
- Lịch sử lưu trên máy theo đường dẫn, tách khỏi file chia sẻ. Kho dùng khối 4 MiB, manifest tách khỏi luồng media. Đã thử 13 lần lưu với video trên 4 MiB và note khác nhau. Chưa đo chi phí ghi đè có lưu lịch sử với thư viện nhiều GB. Lượt Save đầu của benchmark tạo tệp mới nên không đo được chi phí đó.
- Native probe kiểm tra lưu, ghim và mở bản sao 100 ảnh, đọc lại media sau khi dọn cache nhàn rỗi. Test Rust giữ tệp có tác vụ đang chạy khi tắt cache. Giao diện kiểm tra với danh sách rỗng, hai và mười mốc ở kích thước 800 × 650 và 520 × 440. Mặc định lịch sử và cache mở lại mỗi loại 2 GiB. Ngân sách cache áp dụng cho board đã đóng, không giới hạn tài nguyên đang dùng.
