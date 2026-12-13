# R7 · Đánh giá tìm ảnh trên máy

## Điều kiện thử, chốt trước lượt ảnh thật

Chỉ thử trong QA. Không đưa trọng số vào bộ cài, tải tự động hay gửi ảnh của người dùng. Giữ tìm theo màu và bố cục. Mục tiêu của một chế độ bổ sung là tìm thêm reference cùng chủ đề.

1. So cùng tập truy vấn và thư viện. Dùng 100 ảnh riêng biệt mỗi loại trong 5 nhãn của [TensorFlow Flowers](https://www.tensorflow.org/datasets/catalog/tf_flowers), chọn theo thứ tự băm tên tệp. Loại trùng byte. Danh sách tác giả theo từng ảnh và liên kết Flickr nằm trong `flower_photos/LICENSE.txt` trong [gói gốc](https://storage.googleapis.com/download.tensorflow.org/example_images/flower_photos.tgz), [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Tạo biến thể crop và đổi màu trong RAM. Không phát hành lại ảnh. Nhãn loại hoa chỉ dùng để sàng lọc. Vẫn cần bộ reference được người đánh giá chọn với nhân vật, bố cục, ánh sáng, vật liệu và ví dụ không liên quan.
2. Mỗi ảnh truy vấn so với thư viện ảnh gốc. Đo P@10 theo nhãn loại cho ảnh trùng, crop trung tâm còn 65% mỗi chiều, đổi màu và giữ nguyên ảnh nhưng loại chính nó khỏi danh sách. Ba nhóm đầu đo thêm tỷ lệ tìm đúng ảnh nguồn trong 10 kết quả đầu. Không tính biến thể truy vấn chung với ứng viên. Kiểm tra riêng truy vấn không có loại tương ứng bằng cách loại toàn bộ nhãn đó và đo tỷ lệ trả ít nhất một kết quả dưới ngưỡng khoảng cách. Dùng 0,52 cho Frame, 0,35 cho khoảng cách cosine của model. Chưa hiệu chỉnh ngưỡng theo tập đánh giá.
3. Chỉ tiếp tục tích hợp khi P@10 nhóm khác ảnh cùng chủ đề tăng ít nhất 15 điểm phần trăm trên cả tập ảnh thật và tập artist, không có nhóm biến thể giảm tỷ lệ tìm nguồn quá 5 điểm, tỷ lệ trả kết quả khi không có nhãn tương ứng tối đa 10%. Ảnh cùng nhãn có thể giống nhau về màu hoặc chụp cùng bông, nên chưa đủ để kết luận khả năng hiểu bố cục.
4. Ngân sách thử trên máy hiện tại gồm model dưới 20 MiB, tối đa hai luồng suy luận CPU, trung vị dưới 10 ms mỗi ảnh đã giải mã, p95 dưới 25 ms, phần tăng private bytes của phiên suy luận dưới 150 MiB. Theo dõi ít nhất 10.000 lượt, so hai nửa sau khởi động, không tăng kéo dài trên 20 MiB. Ước lượng chỉ mục vector 50.000 mục dưới 200 MiB, sau đó cần đo thật cả tìm và lưu. Ghi riêng thời gian nạp dữ liệu, tạo đặc trưng, truy vấn và giới hạn của phép đo.
5. Nếu không đạt, giữ model trong QA và ghi lý do. Nếu đạt, cần thêm kiểm tra nguồn tải, giấy phép, hash, hủy, mất mạng, xóa, quay lại tìm theo màu và dùng offline trước khi phát hành.

## Kết quả ngày 13/12/2026

**Giữ MobileNetV2 ngoài ứng dụng.** Với 500 ảnh thật, khi bỏ ảnh gốc khỏi danh sách, tỷ lệ đúng loại hoa trong 10 kết quả đầu tăng 47,88 điểm phần trăm. Tuy nhiên, khi loại cả nhóm hoa cùng loại ra khỏi danh sách, 461/500 truy vấn vẫn có ít nhất một ứng viên dưới ngưỡng khoảng cách cosine 0,35. Frame trả 19/500 với ngưỡng hiện tại. Đây là bài đo từ chối gợi ý theo nhãn, không khẳng định mọi ảnh khác nhãn đều không hữu ích với artist.

| Nhóm truy vấn | Đúng nhãn trong 10 ảnh đầu, Frame | Đúng nhãn trong 10 ảnh đầu, MobileNetV2 | Tìm thấy nguồn, Frame | Tìm thấy nguồn, MobileNetV2 |
|---|---:|---:|---:|---:|
| Sao chép | 34,26% | 77,86% | 100% | 100% |
| Crop | 27,16% | 78,04% | 51,8% | 100% |
| Đổi màu | 34,92% | 69,52% | 100% | 99,8% |
| Ảnh khác cùng loại | 26,80% | 74,68% | Đã loại nguồn | Đã loại nguồn |

Đo thứ hạng trên đủ 500 ứng viên trước lọc ngưỡng. Bộ lọc từ chối gợi ý đo riêng. Thời gian tải, kiểm tra SHA-256, giải nén và đọc ảnh 14,43 giây. Frame tạo đặc trưng trung bình 0,082 ms từ mẫu 32 × 32 đã thu nhỏ bằng Pillow, tính khoảng cách 0,074 ms cho 500 ảnh. Kết quả không bao gồm IPC và thời gian đọc file của Library. Không sử dụng ảnh riêng tư của người dùng.

Model xử lý 10.000 lượt lặp trên ảnh đã giải mã. Tính cả resize và chuẩn hóa, trung vị 4,343 ms, p95 4,925 ms, CPU 87,28 giây, ONNX Runtime 1.23.2, i7-14700KF. Private bytes trước khi nạp thư viện ONNX là 551,6 MiB do bộ ảnh thử đang ở trong RAM. Mức tăng đỉnh quan sát được 62,74 MiB từ 40 mẫu cách nhau 250 lượt. Chênh lệch trung vị hai nửa ổn định dưới 0,01 MiB. Phép nhân ma trận theo lô tốn khoảng 0,010 ms mỗi truy vấn 500 ảnh. Dự tính 128.000.000 byte lưu 50.000 vector float16, chưa tính metadata và truy vấn thực trên đĩa. Chưa đo trong app, chưa phải bài chạy nhiều giờ.

Chạy `python -B scripts/bench/photo_search.py --download --model path/to/mobilenetv2-12.onnx --credits credits.txt` trong môi trường có NumPy, Pillow, psutil, ONNX 1.19.1, ONNX Runtime 1.23.2 và Node. Có thể dùng `--archive flower_photos.tgz` thay tùy chọn tải. Tệp credits mới ghi tác giả và URL của đúng 500 ảnh đã chọn. Bộ thử kiểm tra hash gói ảnh và model, đọc ảnh từ tar trong bộ nhớ và tự xóa tệp tải tạm. Chưa có nhãn do artist chọn. Cần tập hiệu chỉnh ngưỡng riêng với ví dụ khác chủ đề trước lần đánh giá tiếp theo.
