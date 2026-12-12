# Frame 2.9.37 · Hiệu năng và độ tin cậy

Ngày 12/12/2026. So sánh [1d3647e](https://github.com/youngmin2k/Frame/tree/1d3647e) với [85da428](https://github.com/youngmin2k/Frame/tree/85da428bea3495e52388c024ac8ed6c330781ac6). Đây là kết quả thử nghiệm trước phát hành trên Windows. Định dạng lưu và số phiên bản ứng dụng giữ nguyên.

## Kết quả chính

Với 5.000 ảnh, Frame dựng 196 phần tử DOM dưới canvas ở vị trí mở đầu, trước đây là 35.007. Khoảng cách giữa các callback khi pan giảm từ trung vị 1.565,2 ms xuống 16,7 ms. Mở board đạt 1,406 giây và Undo một thao tác di chuyển mất 1 ms. Board hỗn hợp 1,07 GB vẫn mở chậm hơn 66 ms và thời gian lưu còn dao động.

### Cùng đường di chuyển, cùng máy

Mỗi ô thể hiện **trước → sau**. Các cột thời gian dùng ms, lấy trung vị của ba lần chạy. Riêng p95 gộp 72 nhịp mỗi thao tác. Bộ nhớ là trung vị của đỉnh private bytes trên cây tiến trình, đơn vị MiB.

| Board | Mở | Lưu | Pan p95 | Zoom p95 | Undo | Bộ nhớ |
|---|---:|---:|---:|---:|---:|---:|
| 100 ảnh | 114 → 81 | 85 → 15 | 16,8 → 16,8 | 16,8 → 18,1 | 1,4 → 0,6 | 317 → 291 |
| 500 ảnh | 248 → 198 | 93 → 52 | 16,8 → 16,8 | 18,9 → 16,8 | 3,0 → 0,7 | 373 → 320 |
| 1.000 ảnh | 465 → 316 | 170 → 104 | 47,7 → 16,8 | 47,5 → 16,8 | 6,3 → 0,8 | 471 → 326 |
| 5.000 ảnh | 2.698 → 1.406 | 1.876 → 982 | 1.872,2 → 16,8 | 1.864,0 → 16,8 | 58,1 → 1,0 | 732 → 398 |
| 10.000 ảnh | — → 2.788 | — → 2.029 | — → 16,8 | — → 16,8 | — → 2,1 | — → 509 |
| 624 ảnh Full HD + 16 video | 1.432 → 1.498 | 1.157 → 1.127 | 32,0 → 16,8 | 38,5 → 16,8 | 5,6 → 0,6 | 720 → 668 |

- Hai mốc p95 của audit đều đạt trên đường đo chuẩn, tối đa 25 ms cho 1.000 ảnh và 33 ms cho 5.000 ảnh. Ba lần mở 5.000 ảnh là 1.498, 1.365 và 1.406 ms. Kết quả sát ngưỡng 1.500 ms ở lượt đầu.
- Board 1,07 GB có ba lần lưu 1.114, 1.127 và 3.416 ms. Cần đo thêm ảnh hưởng của tốc độ ổ đĩa, phần mềm khác và thời gian đồng bộ file. Mở lại có dùng cache mất trung vị 864 ms đến khi ảnh đầu tiên có kích thước. Phép đo này kết thúc sớm hơn phép đo mở trong bảng.
- Board bổ sung gồm 125 JPEG, PDF hai trang, OBJ và một MP4. Cả ba lượt đã lật trang PDF, bật/tắt orbit, phát/dừng video và lưu lại. Không có số đối chứng 85da428 cho board này hoặc bộ 10.000 ảnh.

## Fit All và chất lượng ảnh

Khi ảnh ở xa khung nhìn, Frame tạm gỡ phần tử hiển thị, vẫn giữ thẻ trong dữ liệu. Ở mức thu nhỏ, Frame dùng tối đa bốn lớp chung cho các dãy dài ảnh JPEG, PNG hoặc BMP cục bộ đủ nhỏ. Tối đa 12 ảnh đang giải mã, ngân sách bitmap khoảng 16 triệu pixel và lớp vẽ khoảng 8 triệu pixel. Các giới hạn này không bao gồm bộ nhớ giải mã nội bộ của WebView2. Khi chọn riêng hoặc phóng gần, Frame dùng ảnh gốc. Thẻ có crop, hiệu chỉnh, blend hoặc palette giữ cách hiển thị riêng.

Hai lượt cho mỗi cỡ board sau tinh chỉnh cuối. Kiểm tra pixel tại một thẻ, vùng bấm, chọn thẻ để khôi phục ảnh gốc và bỏ chọn để quay lại lớp chung. Pan 240 px rồi quay lại, zoom đến 130% mức Fit All rồi trở về, kiểm tra lại vùng bấm. Mỗi p95 lấy từ 48 nhịp.

| Ảnh | Fit All qua hai callback | Đủ kích thước mọi ảnh | Pan p95 | Zoom p95 | Đỉnh private bytes |
|---|---:|---:|---:|---:|---:|
| 5.000 | 34,5 ms | 3,89 giây | 17,3 ms | 18,7 ms | 575 MiB |
| 10.000 | 33,2 ms | 11,93 giây | 23,1 ms | 24,6 ms | 724 MiB |

Ảnh hiện dần trong lúc tải. Hai callback đầu chỉ đo việc đổi khung nhìn. Mốc đủ kích thước dựa trên naturalWidth và cũng chưa xác nhận từng pixel đã vẽ xong. Cần tối ưu thêm độ trễ dựng toàn cảnh lần đầu cho 10.000 ảnh. Board có nhiều ảnh đã chỉnh sửa hoặc nhiều loại thẻ xen kẽ có thể dùng ít lớp chung hơn.

## Video

| Trường hợp | Kích hoạt nhóm trước → sau | Khung bị bỏ trước → sau | Đỉnh bộ nhớ trước → sau |
|---|---:|---:|---:|
| 16 × 1080p | 854,8 → 855,1 ms | 5/3.651 → 3/3.614 | 999 → 1.019 MiB |
| 4 × 4K | 125,3 → 126,0 ms | 2/939 → 7/938 | 1.033 → 1.039 MiB |

Hàng đợi lấy hai video gần tâm mỗi lượt bằng một lần duyệt danh sách. Video ngoài màn hình có thời gian chờ 4 giây trước khi bỏ nguồn. Kiểm tra đã xác nhận trạng thái mute ban đầu, phát đơn và phát nhóm, dừng khi bỏ chọn, bỏ nguồn khi ra xa và tải lại khi quay về. Thời gian kích hoạt gần như giữ nguyên. Mẫu 4K tăng số khung bị bỏ, riêng một lượt mất 5/310 khung. Chưa có cơ sở kết luận phát đồng thời nhiều video tiết kiệm bộ nhớ.

Sau khi kết thúc bài thử dài, chạy lại riêng ba lượt mỗi độ phân giải. Nhóm 1080p kích hoạt trong 867,1 ms và bỏ 3/3.632 khung. Nhóm 4K kích hoạt trong 131,9 ms và bỏ 1/935 khung. Chênh lệch giữa các đợt đo cho thấy nên đối chiếu trên nhiều cấu hình và khi đang mở ứng dụng đồ họa.

### Thử độ bền 60 phút

Bản thử trong đợt tích hợp, cùng logic quản lý video, hoàn tất 62 chu kỳ với 16 clip 1080p. Mỗi chu kỳ gồm phát đơn, phát nhóm, bỏ chọn, đưa ra ngoài khung, chờ nhả nguồn, quay lại, đóng board và nghỉ tối đa 50 giây. Các hàng đợi phát nhóm và nhả nguồn đều trống sau khi đóng board. Đo thời gian kích hoạt nhóm trung vị 873,2 ms. Tổng cộng mất 198/74.674 khung trong các đoạn lấy mẫu (0,27%). Riêng một chu kỳ mất 128/1.118 khung lúc một tiến trình thử khác cũng phát nhóm 16 clip 1080p.

Đỉnh private bytes lấy mẫu 1 giây là 1.175 MiB. Với log cách 10 giây, lấy trung vị cửa sổ nghỉ 20–45 giây sau mỗi lần đóng board. 61 chu kỳ có đủ mẫu. Trung vị 10 chu kỳ đầu là 793 MiB và 10 chu kỳ cuối có đủ mẫu là 816 MiB. Vẫn còn bộ nhớ được giữ lại khi nghỉ. Kết quả này chưa loại trừ rò rỉ dài hạn.

## Bảo vệ dữ liệu và Library

- Nếu bỏ qua thẻ khi đọc file, Save đề nghị bản sao và chặn đích trùng với bản gốc trong phiên Tauri hiện tại. Bản sao chỉ có các thẻ đọc được. Bản phục hồi đọc thiếu cũng được giữ lại. Trong một bản Tauri thử riêng, đường dẫn người dùng chọn được giả lập tại hộp thoại Save. Sau khi sửa note, Save đã tạo bản sao có nội dung sửa. Save As đến đường dẫn cũ bị chặn. SHA-256 file gốc trước và sau giống nhau. Chưa thao tác thủ công trên hộp thoại Windows.
- Note trống có nền được giữ lại. Kiểm tra sửa và mở lại có đủ 101/101 thẻ. Recovery chỉ đánh dấu thành công sau khi ghi xong. Khi có lỗi, thử lại tối đa ba lần sau 4,5, 9 và 18 giây. Ca lỗi I/O đầu tiên có lần ghi thứ hai trong vòng 9,8 giây dù không chỉnh thêm.
- Khi số thẻ, thứ tự, nguồn và cấu trúc ổn định, Undo lưu phần thay đổi cho board từ 32 thẻ. Thao tác thay cấu trúc vẫn dùng snapshot đầy đủ. Library tra theo chỉ mục của lần lưu gần nhất. Kiểm tra xóa rồi Undo và xóa → lưu → Undo tránh trỏ nhầm.
- Library chuẩn hóa dữ liệu tìm kiếm một lần và gom cập nhật OCR. Phép đo Node với DOM mô phỏng và 10.000 mục giảm trung vị truy vấn từ 30,61 xuống 1,02 ms, p95 từ 36,44 xuống 1,37 ms. Chưa đo thời gian nhận dạng OCR hoặc vẽ danh sách thật bằng phép đo này.
- Mở cùng board 1,07 GB ba lần giữ một bản giải nén với 1.071.999.823 byte media, trước đây tăng đến 3.215.999.469 byte. Sau khi thoát bình thường còn 0 byte media trong thư mục đo. Cache kiểm tra nội dung từng file khi dùng lại. Frame bảo vệ file đang dùng khi lưu, Recovery hoặc chuyển sang ứng dụng khác. Copy hoặc xuất đường dẫn có thể giữ cả thư mục board tới lúc thoát. Chưa có hạn mức dung lượng cứng. Windows chỉ dọn thư mục phiên cũ có dấu nhận diện hợp lệ, không bị khóa và đã quá bảy ngày.

## Kiểm chứng và tái lập

- 92 test Rust và 25 test JavaScript trên Windows. Workflow [tests.yml](../.github/workflows/tests.yml) chạy khi push hoặc mở PR thông qua [main.yml](../.github/workflows/main.yml). Bước phát hành yêu cầu cả build lẫn test thành công và tag phiên bản.
- 27 lượt trong bộ đo chính. 21 lượt có lưu bản sao, tổng cộng **52.104/52.104** lượt đối chiếu media khớp SHA-256, thứ tự và kích thước. Có kiểm tra tọa độ sau khi dịch một ảnh, loop và note video. Bộ đo cũng kiểm tra tìm thẻ ở xa, export ngoài khung, quét chọn, group, thu/mở section, Auto Layout, Undo/Redo và phạm vi truy cập file.
- Windows 11 Pro, i7-14700KF, 32 GB RAM, RTX 4070 SUPER, WebView2 Chromium 158, canvas 1.120 × 694 px. Dữ liệu tổng hợp, bản Tauri biên dịch release với profile riêng, không ghi vào board cá nhân. Không xóa cache Windows. Đợt thử video dài chạy đồng thời trong lúc đo, có thể gây nhiễu. Bộ đo chính chạy trước tinh chỉnh cuối của lớp Fit All. Phép thử Fit All riêng dùng mã sau tinh chỉnh. Không có số liệu trên máy yếu, VRAM, nguồn video trực tuyến, sự cố mất điện hay bản cài mới.
- Mở tính từ lúc gọi openBoard đến khi các ảnh trong khung có kích thước tự nhiên và qua một callback vẽ. Pan 24 bước, mỗi bước 12 px. Zoom hai chu kỳ 100% đến 67%. Khoảng cách callback phản ánh độ trễ luồng giao diện, không đo FPS trên màn hình. Đếm video qua getVideoPlaybackQuality trong 2,5 giây sau kích hoạt, với clip H.264 cục bộ 30 fps, không có rãnh tiếng. Lấy mẫu private bytes khoảng 120 ms một lần cho bộ đo chính.
- Xem [hướng dẫn benchmark](../scripts/bench/README.md) để cài công cụ. Bộ đo chạy riêng trên desktop Windows, CI chỉ chạy test tự động và build.

```powershell
npm run build:ui
node --test "tests/*.test.cjs"
cargo test --locked --manifest-path src-tauri/Cargo.toml
python -B scripts/bench/run.py --full --repeat 3 --timeout 300
python -B scripts/bench/run.py --cases 5000 10000 --fit-all --timeout 300
python -B scripts/bench/run.py --cases 1080p --soak-minutes 60
python -B scripts/bench/run.py --cases 1080p 4k --repeat 3
```
