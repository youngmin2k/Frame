# R7 · Đánh giá tìm ảnh trên máy

## Chấm lại bằng nhóm ảnh gần truy vấn

Ngày 15/12/2026, dùng lại MobileNetV2-12 đã khóa SHA-256 và hai gallery Flowers 250/250, The Met 90/90. Thử giới hạn 32 ứng viên gần nhất theo cosine. Với mỗi ứng viên, giữ 75% khoảng cách tới truy vấn và cộng 25% khoảng cách trung bình tới bốn ảnh đứng đầu. Bỏ chính ứng viên khỏi trung bình để tránh tự tăng điểm. Khi giả lập gallery thiếu chủ đề đúng, bỏ chủ đề đó trước khi lập lại cả hai danh sách. Chốt ngưỡng trên tập hiệu chỉnh và giữ kết quả tìm theo màu đã qua lọc ở đầu như lượt đối chứng.

| Tập đánh giá | Xếp hạng | P@10 trước ngưỡng model | Có ảnh cùng chủ đề | Gợi ý sai khi chủ đề vắng mặt | Tìm lại crop |
|---|---|---:|---:|---:|---:|
| Flowers | Cosine | 68,00% | 73/250 | 19/250 | 245/250 |
| Flowers | Chấm lại theo nhóm gần | 68,92% | 58/250 | 17/250 | 225/250 |
| The Met | Cosine | 50,89% | 8/90 | 4/90 | 70/90 |
| The Met | Chấm lại theo nhóm gần | 50,44% | 6/90 | 4/90 | 59/90 |

Cả hai phương án giữ đủ bản sao và ảnh đổi màu. Chấm lại theo nhóm gần làm giảm tỷ lệ tìm được ảnh cùng chủ đề và ảnh crop trên cả hai tập. Kết quả dưới ngưỡng tích hợp, bài chấm độ hữu ích bởi artist vẫn đang chờ. [Nguồn Flowers](https://www.tensorflow.org/datasets/catalog/tf_flowers) · [Danh mục The Met](https://huggingface.co/datasets/metmuseum/openaccess/tree/c65f8d6041aea7b3bc767a54d93772c3c6a365f6)

## Chuẩn hóa khoảng cách theo lân cận

Ngày 15/12/2026, dùng lại MobileNetV2-12 đã khóa SHA-256, cùng gallery hiệu chỉnh và đánh giá của Flowers và The Met. Với mỗi ảnh, lấy khoảng cách cosine tới kết quả gần thứ bảy làm bán kính. Thử chia khoảng cách cho bán kính truy vấn, hoặc cho trung bình nhân của bán kính truy vấn và bán kính ứng viên. Khi chính ảnh truy vấn nằm trong gallery, bỏ nó khỏi phép tính bán kính. Khi mô phỏng gallery thiếu chủ đề đúng, tính lại cả hai bán kính chỉ từ ảnh còn hiện diện. Vẫn hiệu chỉnh ở 5% gợi ý sai trên tập riêng và giữ kết quả tìm theo màu đã qua lọc ở đầu. [Lệnh chạy](../scripts/bench/README.md#pooled-mobilenetv2-regions)

| Tập đánh giá | Đặc trưng / bán kính | P@10 trước lọc | Có ảnh cùng nhãn sau lọc | Gợi ý khi bỏ nhãn đúng | Tìm nguồn sau crop |
|---|---|---:|---:|---:|---:|
| Flowers | Toàn ảnh / truy vấn | 67,88% | 54/250 | 23/250 | 247/250 |
| Flowers | Toàn ảnh / hai phía | 68,92% | 64/250 | 24/250 | 247/250 |
| Flowers | Toàn ảnh + vùng / truy vấn | 70,36% | 49/250 | 21/250 | 248/250 |
| Flowers | Toàn ảnh + vùng / hai phía | 70,04% | 60/250 | 23/250 | 248/250 |
| The Met | Toàn ảnh / truy vấn | 50,78% | 19/90 | 7/90 | 80/90 |
| The Met | Toàn ảnh / hai phía | 51,11% | 17/90 | 5/90 | 79/90 |
| The Met | Toàn ảnh + vùng / truy vấn | 49,44% | 19/90 | 8/90 | 82/90 |
| The Met | Toàn ảnh + vùng / hai phía | 52,11% | 18/90 | 4/90 | 80/90 |

Mọi cấu hình giữ đủ bản sao và ảnh đổi màu. Mốc tốt nhất trước đó cho tỷ lệ có ảnh cùng nhãn sau lọc là 73/250 trên Flowers và 18/90 trên The Met. Chuẩn hóa theo lân cận nâng The Met lên 19/90, trong khi Flowers chỉ đạt tối đa 64/250. Cả hai dưới ngưỡng ít nhất một ảnh cùng chủ đề cho 50% truy vấn. Phép thử này chỉ xếp hạng lại các vector đã tính, chưa đo chi phí bán kính ở chỉ mục 50.000 ảnh. Bài chấm ẩn tên tiếp tục dùng tập ứng viên đã chốt.

## So khớp theo vùng trong cùng lượt suy luận

Ngày 15/12/2026, thử lấy thêm bốn vùng 4 × 4 chồng nhau trên bản đồ đặc trưng 7 × 7 của MobileNetV2-12. Một lượt suy luận ở 224 px lấy cả đặc trưng toàn ảnh 1.280 chiều và bốn vùng 320 chiều. Lưu vùng bằng int8 đối xứng và chuẩn hóa L2 khi tính khoảng cách. Điểm vùng là trung bình cosine của vùng gần nhất theo hai chiều. Điểm cuối lấy trung bình của điểm vùng và điểm toàn ảnh. Bốn vùng là vùng của bản đồ đặc trưng, mỗi vùng có thể chịu ảnh hưởng của ngữ cảnh xung quanh. [Cách chạy phép thử](../scripts/bench/README.md#pooled-mobilenetv2-regions)

Giữ gallery Flowers 250/250 và The Met 90/90, cùng quy tắc lấy ngưỡng 5% trên gallery hiệu chỉnh. Thử khoảng cách trực tiếp và khoảng cách chia cho trung vị gallery. Trong ca bỏ toàn bộ ảnh cùng nhãn, tính lại trung vị trên các ảnh còn lại. Giữ các kết quả theo màu qua lọc ở đầu và dùng model điền vị trí còn trống. P@10 trong bảng bỏ ngưỡng của model, còn các cột sau tính đủ ngưỡng.

| Tập đánh giá | Đặc trưng / ngưỡng | P@10 cùng nhãn | Có ảnh cùng nhãn sau lọc | Gợi ý khi bỏ nhãn đúng | Tìm nguồn sau bản sao / crop / đổi màu |
|---|---|---:|---:|---:|---:|
| Flowers | Toàn ảnh / trực tiếp | 67,88% | 73/250 | 20/250 | 250 / 245 / 250 |
| Flowers | Toàn ảnh / trung vị | 67,88% | 68/250 | 17/250 | 250 / 249 / 250 |
| Flowers | Toàn ảnh + vùng / trực tiếp | 70,36% | 64/250 | 15/250 | 250 / 246 / 250 |
| Flowers | Toàn ảnh + vùng / trung vị | 70,36% | 56/250 | 14/250 | 250 / 248 / 250 |
| The Met | Toàn ảnh / trực tiếp | 50,78% | 8/90 | 4/90 | 90 / 71 / 90 |
| The Met | Toàn ảnh / trung vị | 50,78% | 15/90 | 6/90 | 90 / 76 / 90 |
| The Met | Toàn ảnh + vùng / trực tiếp | 49,44% | 6/90 | 6/90 | 90 / 75 / 90 |
| The Met | Toàn ảnh + vùng / trung vị | 49,44% | 18/90 | 7/90 | 90 / 79 / 90 |

Trên The Met, dùng vùng với ngưỡng trung vị giữ thêm 3 truy vấn có ảnh cùng chủ đề và tìm lại thêm 3 ảnh crop. P@10 giảm 1,34 điểm phần trăm. Trên Flowers, P@10 tăng nhưng cả hai cách đặt ngưỡng đều giữ ít ảnh cùng chủ đề hơn toàn ảnh. Tỷ lệ tốt nhất của phương pháp theo vùng sau lọc là 18/90 và 64/250, còn dưới yêu cầu 50%.

Nhánh ONNX có 8.844.200 byte. Trên i7-14700KF với ONNX Runtime 1.23.2, hai luồng CPU và 10.000 lượt, trung vị là 4,695 ms, p95 là 5,314 ms và tổng thời gian CPU là 94,83 giây. Private bytes đạt đỉnh 105,48 MiB từ mốc 26,98 MiB trước khi nạp model, chênh lệch trung vị giữa hai nửa là 0,06 MiB. Ước tính 193.600.000 byte cho 50.000 mục, gồm đặc trưng toàn ảnh float16, đặc trưng vùng int8 và SHA-256. Đây là phép đo mã hóa và mức lưu trữ theo định dạng thử. Chưa đo đọc ghi chỉ mục vùng ở 50.000 mục.

### Chi tiết trong tranh Brueghel

Dùng lại đúng archive và nhãn ArtMiner đã khóa SHA-256. Kiểm tra toàn tranh và vùng motif trên gallery hiệu chỉnh 407 tranh và gallery đánh giá 1.172 tranh. Mỗi phương pháp lấy ngưỡng khoảng cách trực tiếp riêng cho từng loại truy vấn, với giới hạn 5% gợi ý sai trên gallery hiệu chỉnh. Lượt này đo riêng model và đặc trưng vùng nên không dùng tìm theo màu.

| Truy vấn đánh giá | Phương pháp | P@10 cùng motif | Có tranh cùng motif sau lọc | Gợi ý khi bỏ tranh cùng motif |
|---|---|---:|---:|---:|
| Toàn tranh | Toàn ảnh | 44,39% | 57/114 | 22/114 |
| Toàn tranh | Toàn ảnh + vùng | 47,89% | 69/114 | 31/114 |
| Vùng motif | Toàn ảnh | 11,92% | 12/219 | 27/219 |
| Vùng motif | Toàn ảnh + vùng | 13,11% | 22/219 | 42/219 |

Với 114 truy vấn nguồn ở mỗi nhóm, toàn ảnh tìm lại 114 bản sao, 97 ảnh crop và 59 ảnh đổi màu. Thêm vùng cho 114 bản sao, 90 ảnh crop và 71 ảnh đổi màu. Hai phương pháp dùng chung 1.619 lượt mã hóa mất 7,55 giây và hai lượt xếp hạng mất tổng 0,331 giây. Việc thêm vùng giúp giữ thêm tranh đúng, nhưng tỷ lệ gợi ý khi gallery đã bỏ motif phù hợp tăng lên 27,19% với toàn tranh và 19,18% với vùng motif. Cả hai cao hơn giới hạn 10%. Cấu hình theo vùng chưa đạt điều kiện tích hợp. Các nhãn motif do tác giả bộ dữ liệu đánh dấu. Bài artist chọn ảnh đáng thêm vào board vẫn chờ kết quả. [Ảnh và nhãn ArtMiner](https://github.com/XiSHEN0220/ArtMiner/tree/043e25e7f2883c80661ab42a1ea1b5bcdeda5dff#dataset-and-model)

## PE-Core T16 INT8

Ngày 15/12/2026, thử nhánh ảnh PE-Core T16 theo Apache 2.0. Dùng tệp safetensors tại revision `29e4ebb`, SHA-256 `d97f3436c9bf0cf067d92954d868012df87b74d438d153e386a4d2295166c253`. Xuất ONNX ở từng kích thước cố định bằng timm 1.0.32 và PyTorch CPU 2.9.1. Lượng tử hóa trọng số INT8 theo kênh cho MatMul và Gemm với ONNX Runtime 1.23.2. Tiền xử lý theo cấu hình PE-Core là resize ảnh RGB thành hình vuông bằng bilinear và chuẩn hóa về −1 đến 1. Điều kiện cấp phép của MobileCLIP2 giới hạn ở nghiên cứu phi thương mại và loại trừ phát triển sản phẩm. [PE-Core T16](https://huggingface.co/facebook/PE-Core-T16-384) · [Trọng số nhánh ảnh](https://huggingface.co/timm/vit_pe_core_tiny_patch16_384.fb/tree/29e4ebb6cc0502b84ba432add45499f4ffa44238) · [Cấu hình PE-Core](https://huggingface.co/timm/PE-Core-T-16-384/blob/7fe539ed578ac49a1c2b4f946e4b0747704c825a/open_clip_config.json) · [Giấy phép MobileCLIP2](https://huggingface.co/apple/MobileCLIP2-S0/blob/3136ea51c8ed56b9f9abfab04cb816735aaad6cb/LICENSE)

Chọn kích thước lớn nhất đạt giới hạn tài nguyên trước khi chấm ảnh. Mỗi lượt sàng lọc có 160 phép mã hóa sau 12 lượt làm nóng, tính cả resize và chuẩn hóa trên i7-14700KF, Windows x64 và hai luồng CPU.

| Kích thước | Nhánh ảnh | Trung vị / p95 | Cosine thấp nhất so với bản float trên 8 ảnh tổng hợp |
|---|---:|---:|---:|
| 384 px | 14.533.692 byte | 35,040 / 36,915 ms | 0,9795 |
| 256 px | 10.355.772 byte | 13,652 / 14,498 ms | 0,9778 |
| 224 px | 9.572.412 byte | 10,264 / 11,385 ms | 0,9697 |
| 192 px | 8.893.500 byte | 7,757 / 8,303 ms | 0,9774 |

Ở 10.000 lượt với bản 192 px, trung vị là 7,655 ms, p95 là 8,388 ms và tổng thời gian CPU là 153,11 giây. Private bytes từ 27,06 lên 58,82 MiB khi nạp phiên, đạt 70,30 MiB trong lúc đo. Trung vị của hai nửa lượt đo chênh 0,02 MiB. Mỗi embedding có 512 thành phần. Ước tính 52.800.000 byte cho 50.000 vector float16 kèm SHA-256, chưa tính metadata hoặc đo thao tác đọc và ghi trên đĩa bằng model này.

Dùng bản 192 px với SHA-256 `a6122239731944560b7788ba822e64b3f7bd3472339f359ff112077b0a1f4fb1`. Giữ đúng hai cặp gallery Flowers 250/250 và The Met 90/90. Chỉ dùng tác phẩm có cờ public domain, đúng tác giả và trùng SHA-256 với manifest TinyCLIP. Hiệu chỉnh ngưỡng riêng cho Frame và PE-Core trên gallery hiệu chỉnh bằng quy tắc 5% gợi ý sai. Với kết hợp, giữ kết quả theo màu đã qua lọc ở đầu rồi điền các vị trí còn trống bằng PE-Core. P@10 trong bảng bỏ ngưỡng PE-Core để đo thứ hạng, còn các cột sau tính đủ ngưỡng.

| Tập đánh giá | Phương pháp | P@10 cùng nhãn | Có ảnh cùng nhãn sau lọc | Gợi ý khi bỏ nhãn đúng | Tìm nguồn sau bản sao / crop / đổi màu |
|---|---|---:|---:|---:|---:|
| Flowers | Frame | 26,04% | 14/250 | 6/250 | 250 / 14 / 250 |
| Flowers | PE-Core T16 | 59,24% | 39/250 | 8/250 | 250 / 148 / 28 |
| Flowers | Frame + PE-Core T16 | 59,12% | 45/250 | 14/250 | 250 / 153 / 250 |
| The Met | Frame | 26,78% | 2/90 | 2/90 | 90 / 4 / 90 |
| The Met | PE-Core T16 | 41,89% | 10/90 | 2/90 | 90 / 17 / 10 |
| The Met | Frame + PE-Core T16 | 41,89% | 10/90 | 4/90 | 90 / 20 / 90 |

Kết hợp giữ đủ bản sao và ảnh đổi màu, nhưng tỷ lệ tìm được ít nhất một ảnh cùng chủ đề sau lọc là 18% trên Flowers và 11,11% trên The Met. Cả hai còn dưới yêu cầu 50%. MobileNetV2 chuẩn hóa theo trung vị vẫn cao hơn trên The Met với 15/90. PE-Core T16 chưa đủ điều kiện tích hợp. Chưa có kết quả mới cho bài artist chấm ẩn tên. [Cách chạy phép thử](../scripts/bench/README.md#pe-core-t16)

## Giữ kết quả hiện tại và bổ sung ảnh cùng chủ đề

Ngày 15/12/2026, thử giữ các kết quả theo màu đã qua lọc của Frame ở đầu danh sách, rồi dùng MobileNetV2 hoặc DINOv2 Small Q4 56 px cho các vị trí còn lại. So sánh khoảng cách cosine trực tiếp với khoảng cách chia cho trung vị của gallery ứng viên. Hiệu chỉnh hai ngưỡng riêng trên tập hiệu chỉnh đã chốt, mỗi ngưỡng giới hạn 5% truy vấn gợi ý sai khi loại nhãn đúng. Ở phép đo ảnh không liên quan, loại nhãn đúng trước khi tính lại trung vị. Với phép đo ảnh cùng chủ đề, loại chính ảnh truy vấn trước khi tính trung vị và xếp hạng. Dùng cùng ảnh và các biến thể trên hai tập bên dưới. Đây là lần thử bổ sung trên gallery đã dùng trước đó.

| Tập đánh giá | Phương pháp | P@10 cùng nhãn trước lọc | Có ảnh cùng nhãn sau lọc | Gợi ý khi bỏ nhãn đúng | Tìm đúng nguồn sau bản sao / crop / đổi màu |
|---|---|---:|---:|---:|---:|
| The Met | Frame hiện tại | 26,78% | 2/90 | 2/90 | 90 / 4 / 90 |
| The Met | Frame + MobileNetV2, cosine | 50,89% | 8/90 | 4/90 | 90 / 70 / 90 |
| The Met | Frame + MobileNetV2, chuẩn hóa theo trung vị | 50,89% | 15/90 | 6/90 | 90 / 76 / 90 |
| The Met | Frame + DINOv2, cosine | 40,56% | 5/90 | 4/90 | 90 / 28 / 90 |
| The Met | Frame + DINOv2, chuẩn hóa theo trung vị | 40,56% | 5/90 | 4/90 | 90 / 33 / 90 |
| Flowers | Frame hiện tại | 26,04% | 14/250 | 6/250 | 250 / 14 / 250 |
| Flowers | Frame + MobileNetV2, cosine | 68,00% | 73/250 | 19/250 | 250 / 245 / 250 |
| Flowers | Frame + MobileNetV2, chuẩn hóa theo trung vị | 68,00% | 68/250 | 17/250 | 250 / 249 / 250 |
| Flowers | Frame + DINOv2, cosine | 65,76% | 91/250 | 19/250 | 250 / 192 / 250 |
| Flowers | Frame + DINOv2, chuẩn hóa theo trung vị | 65,76% | 81/250 | 17/250 | 250 / 184 / 250 |

Giữ lớp lọc hiện tại giúp tìm đủ bản sao và ảnh đổi màu ở cả hai tập. Trên The Met, chuẩn hóa MobileNetV2 theo trung vị tăng từ 8 lên 15 truy vấn có kết quả cùng chủ đề. Tỷ lệ cao nhất sau lọc vẫn dưới ngưỡng 50% ở cả hai tập. Thử nghiệm này chưa thay đổi điều kiện tích hợp model hoặc thay thế bài artist đánh giá độ hữu ích.

## ConvNeXt V2 Atto và DINOv2 với đầu vào nhỏ hơn

Ngày 15/12/2026, thử hai cấu hình thoả bước sàng lọc CPU trên i7-14700KF, Windows x64, ONNX Runtime 1.23.2, hai luồng. ConvNeXt V2 Atto uint8 dùng ảnh 128 px và vector 320 chiều sau LayerNorm cuối. DINOv2 Small Q4 dùng ảnh 56 px, vector CLS 384 chiều và `accuracy_level=4` cho 72 toán tử `MatMulNBits`. Cả hai lấy crop giữa sau khi resize cạnh ngắn theo tỷ lệ 0,875, rồi chuẩn hóa ImageNet và L2. Đây là kích thước đầu vào để lập chỉ mục, dữ liệu ảnh nguồn giữ nguyên.

| Cấu hình | Dung lượng nhánh ảnh | Trung vị / p95 ở 96 lượt | Ước tính chỉ mục 50.000 ảnh |
|---|---:|---:|---:|
| ConvNeXt V2 Atto uint8, 128 px | 3.744.414 byte | 9,034 / 9,757 ms | 33.600.000 byte |
| DINOv2 Small Q4, 56 px, int8 cho activation | 16.862.760 byte | 8,590 / 9,227 ms | 40.000.000 byte |

Chốt trọng số ConvNeXt tại revision `77586af`, SHA-256 nhánh ảnh `872a9ba8a16bb852be925454d444edeb5779a1e3981ddba16d954f65f62974b3`. DINOv2 dùng revision `08c606e`, SHA-256 sau khi đặt tham số toán tử `2ff3ff729c510c9ce73321b753cfff3ba2996f095637d559f86debddcd9054f2`. Chỉ mục ước tính lưu float16 và SHA-256 mỗi ảnh. Hai cấu hình vượt được bước sàng lọc ngắn, chưa có số đo 10.000 lượt. Ở các kích thước liền trước, ConvNeXt 144 px đạt trung vị 10,523 ms và DINOv2 70 px đạt 12,475 ms, đều vượt mức 10 ms. [ConvNeXt gốc](https://huggingface.co/facebook/convnextv2-atto-1k-224) · [ConvNeXt ONNX](https://huggingface.co/Xenova/convnextv2-atto-1k-224/tree/77586af951a49b55d1aa10ac9464507048bb199c) · [Toán tử ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/v1.23.2/docs/ContribOperators.md#commicrosoftmatmulnbits)

So trên hai tập ảnh thật với gallery hiệu chỉnh và đánh giá tách riêng. Flowers dùng 250 ảnh mỗi tập từ gói CC BY đã chốt SHA-256. The Met dùng đủ 180 mã tác phẩm từ lượt TinyCLIP, chia 90/90. Khi API của The Met trả HTTP 403 giữa lượt lấy, dùng bản CSV CC0 mà chính The Met công bố tại revision `c65f8d6`. Cả 180 tác phẩm có cờ public domain và giữ đúng tác giả, một nhan đề được rút gọn. SHA-256 của từng ảnh tải bằng URL gốc trong danh mục vẫn trùng lượt TinyCLIP. Tệp danh mục có SHA-256 `ea654951c5adbef3f73f2f73f58af8aa9c2954eea49dd1dca811362205003914`. Dấu vân tay của danh sách `id:sha256` theo thứ tự manifest là `12ebee9f77aba75010524651f71a4c8d66423a866e0f434970be67c045cf2155`. [Danh mục CC0 của The Met](https://huggingface.co/datasets/metmuseum/openaccess/tree/c65f8d6041aea7b3bc767a54d93772c3c6a365f6)

| Tập đánh giá | Cách tìm | P@10 cùng nhãn trước lọc | Có ảnh cùng nhãn sau lọc | Gợi ý khi bỏ nhãn đúng | Tìm nguồn sau bản sao / crop / đổi màu |
|---|---|---:|---:|---:|---:|
| Flowers | Frame hiện tại | 26,04% | 14/250 | 6/250 | 250 / 14 / 250 |
| Flowers | MobileNetV2 | 68,24% | 69/250 | 13/250 | 250 / 245 / 159 |
| Flowers | ConvNeXt V2 Atto | 65,40% | 35/250 | 4/250 | 250 / 41 / 41 |
| Flowers | DINOv2 Small | 65,96% | 88/250 | 13/250 | 250 / 187 / 84 |
| The Met | Frame hiện tại | 26,78% | 2/90 | 2/90 | 90 / 4 / 90 |
| The Met | MobileNetV2 | 50,89% | 8/90 | 2/90 | 90 / 70 / 86 |
| The Met | ConvNeXt V2 Atto | 48,11% | 8/90 | 6/90 | 90 / 40 / 70 |
| The Met | DINOv2 Small | 40,56% | 3/90 | 2/90 | 90 / 26 / 49 |

Đo các lượt mã hóa 750 ảnh và biến thể ở tập Flowers lần lượt mất 6,53 giây cho ConvNeXt và 6,43 giây cho DINOv2, gồm thời gian xếp hạng. Cả hai ứng viên tăng P@10 ở một hoặc cả hai gallery. Sau khi hiệu chỉnh ngưỡng trên tập riêng, recall ảnh liên quan vẫn dưới mức 50% và recall ảnh đổi màu giảm quá 5 điểm phần trăm. Vì vậy hai cấu hình chưa đủ điều kiện tích hợp. Các nhãn chính thức của bảo tàng giúp kiểm tra chủ đề. Bài artist chọn ảnh đáng lưu vẫn cần kết quả riêng.

## Sàng lọc hiệu năng DINOv2 Small Q4

Ngày 15/12/2026, chạy bản ONNX Q4 đã chốt revision `08c606e`, 16.861.104 byte, SHA-256 `0f4a7f7d8524f2959407d0f35b09281111bc90c6ed105509290e36da1c669314`. Trọng số gốc DINOv2 Small công bố theo Apache 2.0. Trên Windows x64, i7-14700KF, ONNX Runtime 1.23.2 và hai luồng CPU, đo 160 lượt trên tám ảnh RGB tổng hợp đã có sẵn trong RAM, sau 12 lượt làm nóng. Dùng kích thước cạnh ngắn 256, crop giữa 224, chuẩn hóa theo cấu hình model và lấy vector CLS 384 chiều. [DINOv2 Small](https://huggingface.co/facebook/dinov2-small) · [Bản ONNX](https://huggingface.co/onnx-community/dinov2-small-ONNX/tree/08c606e3123472a388efa59181b677d428f69bbd)

Trung vị 91,44 ms, p95 102,81 ms, tính cả resize và chuẩn hóa. Phiên mất 66,2 ms để khởi tạo, private bytes tăng 41,66 MiB sau làm nóng. Chỉ mục 50.000 vector float16 kèm SHA-256 ước tính 40.000.000 byte. Lượt sàng lọc vượt cả ngân sách trung vị 10 ms và p95 25 ms nên dừng trước bài dài hạn và bài chấm chất lượng ảnh. Kết quả chỉ loại cấu hình Q4 này trên CPU đã thử.

## Kết hợp tìm theo màu và MobileNetV2

Ngày 15/12/2026, chia 500 ảnh TensorFlow Flowers thành hai tập 250 ảnh. Lấy xen kẽ các ảnh đã sắp theo hash trong mỗi nhóm, mỗi tập có 50 ảnh mỗi loại và không trùng SHA-256. Dùng ngưỡng không cùng nhãn của tập hiệu chỉnh để chuẩn hóa khoảng cách của Frame và MobileNetV2. Phương án thứ nhất lấy trung bình với trọng số 35% Frame và 65% MobileNetV2. Phương án thứ hai lấy khoảng cách nhỏ hơn của mỗi cặp. Ngưỡng lọc của mỗi phương án lấy riêng từ tập hiệu chỉnh theo cùng quy tắc 5%. Dùng mô tả ảnh từ `frame_scores`, vector MobileNetV2 float16 và các hàm `threshold_for`, `filtered` hiện có. Điều khoản sử dụng nằm trong file giấy phép đi kèm bộ ảnh. [TensorFlow Flowers](https://www.tensorflow.org/datasets/catalog/tf_flowers)

| Tập đánh giá | Frame | MobileNetV2 | Trọng số 35/65 | Khoảng cách nhỏ hơn |
|---|---:|---:|---:|---:|
| P@10 khác ảnh cùng loại, trước lọc | 26,04% | 68,12% | 66,04% | 49,88% |
| Có ít nhất một ảnh khác cùng loại sau lọc | 14/250 | 70/250 | 49/250 | 55/250 |
| Có gợi ý khi bỏ ảnh cùng loại | 2,40% | 5,60% | 2,80% | 4,00% |
| Tìm lại bản sao sau lọc | 250/250 | 250/250 | 250/250 | 250/250 |
| Tìm lại ảnh crop sau lọc | 14/250 | 245/250 | 232/250 | 241/250 |
| Tìm lại ảnh đổi màu sau lọc | 250/250 | 160/250 | 245/250 | 250/250 |

Cả hai cách kết hợp giữ được nhiều ảnh đổi màu hơn MobileNetV2 và tìm lại ảnh crop tốt hơn Frame. Khả năng tìm ảnh khác cùng loại sau lọc vẫn dưới yêu cầu tìm được ảnh liên quan ở ít nhất một nửa số truy vấn. Lượt lấy bộ ảnh The Met dừng khi API trả HTTP 403, nên chưa có kết quả tương ứng cho tác phẩm nghệ thuật. Bài chấm ẩn tên không đổi và model vẫn nằm ngoài ứng dụng.

## Tìm motif trên tranh Brueghel

Ngày 15/12/2026, dùng bộ ảnh Brueghel mà nhóm ArtMiner công bố cho nghiên cứu và 273 vùng được họ gán nhãn theo 10 motif. Khóa file nhãn theo commit `043e25e` và SHA-256. Mở ZIP ở chế độ chỉ đọc, giải mã trong RAM và loại 8 file trùng byte khỏi 1.587 ảnh. Không phân phối ảnh trong repo hoặc bộ cài. Giấy phép MIT của repo ArtMiner áp dụng cho mã nguồn, chưa xác minh quyền phân phối lại toàn bộ ảnh. [Bài báo CVPR 2019](https://openaccess.thecvf.com/content_CVPR_2019/papers/Shen_Discovering_Visual_Patterns_in_Art_Collections_With_Spatially-Consistent_Feature_Learning_CVPR_2019_paper.pdf) · [Dữ liệu ArtMiner](https://github.com/XiSHEN0220/ArtMiner/tree/043e25e7f2883c80661ab42a1ea1b5bcdeda5dff#dataset-and-model)

Chia theo hash file ra hai gallery riêng, 407 ảnh để hiệu chỉnh và 1.172 ảnh để đánh giá. Loại chính tranh nguồn khi tìm tranh có motif chung. Truy vấn lần lượt bằng toàn bộ tranh và bằng vùng motif đã gán nhãn. Truy vấn bản sao, crop giữa ảnh và đổi màu vẫn giữ tranh nguồn trong gallery để kiểm tra khả năng tìm lại. Tỷ lệ gợi ý sai được tính sau khi bỏ tất cả ứng viên cùng nhãn. Tranh chưa gán nhãn có thể chứa motif chưa được đánh dấu. Đây là bài tìm tranh ở mức ảnh, không đo độ chính xác của bounding box như bài báo.

| Tập đánh giá | Frame | MobileNetV2 | TinyCLIP |
|---|---:|---:|---:|
| P@10 tranh có motif chung, từ ảnh toàn tranh | 42,46% | 44,39% | 45,35% |
| Có ít nhất một tranh đúng motif sau lọc, từ ảnh toàn tranh | 67/114 | 57/114 | 23/114 |
| Gợi ý sau khi bỏ tranh cùng nhãn, từ ảnh toàn tranh | 8,77% | 19,30% | 3,51% |
| P@10 khi truy vấn bằng vùng motif | 1,05% | 11,92% | 4,66% |
| Có tranh đúng motif trong top 10 trước lọc, từ vùng motif | 19/219 | 116/219 | 50/219 |
| Có tranh đúng motif trong top 10 sau lọc, từ vùng motif | 0/219 | 12/219 | 1/219 |
| Gợi ý sau khi bỏ tranh cùng nhãn, từ vùng motif | 25,57% | 12,33% | 2,28% |
| Tìm lại đúng ảnh nguồn sau crop và lọc | 4/114 | 97/114 | 36/114 |
| Tìm lại đúng ảnh nguồn sau đổi màu và lọc | 114/114 | 59/114 | 20/114 |

Mỗi phương pháp mã hóa 1.619 ảnh và biến thể trong tập đánh giá. Thời gian gồm tạo đặc trưng, tính khoảng cách và xếp hạng lần lượt là 1,605 / 7,549 / 15,307 giây. Không tính tải hoặc tạo phiên ONNX. MobileNetV2 tìm tốt hơn từ vùng chi tiết nhưng chưa vượt ngưỡng gợi ý sai 10% khi lọc. Cả hai model cải thiện dưới 3 điểm phần trăm ở truy vấn toàn tranh. Kết quả vẫn chưa đạt điều kiện tích hợp. Điểm này đo motif do nhà nghiên cứu xác định. Đánh giá ảnh nào đáng thêm vào board của artist vẫn dùng bài chấm riêng.

## Đối chiếu TinyCLIP với hai cách tìm ảnh hiện tại

Ngày 14/12/2026, dùng hai tập 90 ảnh The Met đã định danh. Kiểm tra lại quyền public domain, tác giả và nhan đề. 41 tệp JPEG có SHA-256 mới. Dùng cùng lượt dữ liệu cho cả ba phương pháp và kiểm tra hai tập không có ảnh trùng hash. Chọn ngưỡng trên tập hiệu chỉnh trước khi tính điểm trên tập đánh giá. Giữ yêu cầu tối thiểu 45/90 ảnh mẫu có ít nhất một ảnh cùng nhãn trong kết quả sau lọc.

| 90 truy vấn đánh giá | Frame | MobileNetV2 | TinyCLIP |
|---|---:|---:|---:|
| P@10 ảnh khác cùng nhãn, trước lọc | 26,78% | 50,78% | 54,89% |
| Gợi ý khi thư viện không có cùng nhãn, sau lọc | 2/90 | 2/90 | 2/90 |
| Có ít nhất một ảnh khác cùng nhãn, sau lọc | 2/90 | 8/90 | 9/90 |
| Tìm lại đúng ảnh nguồn sau crop và lọc | 4/90 | 71/90 | 46/90 |
| Tìm lại đúng ảnh nguồn sau đổi màu và lọc | 90/90 | 86/90 | 48/90 |

TinyCLIP tăng P@10 trước lọc. Khi áp dụng ngưỡng 0,10676, model vẫn hụt yêu cầu tìm ảnh cùng chủ đề và làm giảm khả năng tìm lại ảnh đổi màu. Giữ thử nghiệm ngoài ứng dụng.

TinyCLIP dùng [trọng số MIT của tác giả](https://huggingface.co/wkcn/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M) và [bản ONNX uint8 đã chốt revision](https://huggingface.co/onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX/tree/9463a9c508a344c837ffefe9d724f3827bf2dc79). Xác minh SHA-256 trước khi lấy riêng nhánh ảnh. Nhánh này chiếm 8.925.132 byte. ONNX Runtime CPU khởi tạo được bản uint8. Bản int8 đầy đủ không chạy được toán tử ConvInteger trên runtime đã thử. Với 10.000 lượt ở hai luồng CPU, bản uint8 có trung vị 9,518 ms, p95 10,779 ms và 190,3 giây CPU. Tăng 24,44 MiB khi nạp phiên trước khi đọc ảnh. Trung vị RAM hai nửa của lượt suy luận giữ nguyên ở độ chính xác đo. Vector 512 chiều ước tính 52.800.000 byte cho 50.000 mục gồm SHA-256. Chưa đo trực tiếp thao tác đọc và ghi chỉ mục TinyCLIP.

Lệnh `python -B scripts/bench/tinyclip_search.py --download --met out/bench/met-credits-2.jsonl --mobilenet out/visual-eval/net.onnx --credits out/bench/met-tinyclip.jsonl`. Tệp credits mới có SHA-256 `6c89081a56d4e0d4071f1c03f9174f534a8300f5d18d2245600e43f0e7c7f8fb`. Tập dùng trong bảng chấm ẩn tên cũ vẫn giữ thứ tự và khóa chấm ban đầu. Chưa có điểm từ người dùng.

## Dung lượng và truy vấn 50.000 vector ngày 14/12/2026

Chạy [vector_index.py](../scripts/bench/README.md#offline-retrieval-measurements) trên Windows x64, i7-14700KF, ONNX Runtime 1.23.2, hai luồng CPU. Bộ ảnh Flowers có 500 ảnh nguồn, mỗi ảnh lấy 100 vùng cắt khác vị trí. Giữ ảnh nguồn đã giải mã trong RAM. Dùng 50.000 mẫu để đo tải. Không coi các vùng cắt là 50.000 ảnh độc lập khi đánh giá chất lượng.

| Phép đo | Kết quả |
|---|---:|
| Nạp model và khởi tạo phiên | 0,916 giây |
| Tạo vùng cắt, băm, suy luận, ghi và đồng bộ tệp | 341,926 giây thực, 669,75 giây CPU |
| Suy luận gồm resize và chuẩn hóa, trung vị / p95 / tối đa | 4,616 / 10,284 / 76,467 ms |
| 1.280 giá trị float16 và SHA-256 mỗi mục | 129.600.000 byte (123,60 MiB) |
| Private MiB trước khi nạp model / cao nhất lấy mẫu lúc ghi / lúc đọc | 240,41 / 320,86 / 353,92 |
| Chênh lệch trung vị RAM giữa hai nửa khi ghi | +1,04 MiB |
| Mở lại và tìm đầu tiên | 156,497 ms |
| 31 lần tiếp theo, trung vị / p95 / tối đa | 156,451 / 160,196 / 161,521 ms |

Đọc từng khối 512 hàng, tính điểm với toàn bộ chỉ mục và sắp xếp lấy mười hàng đầu. Mỗi lần mở lại tệp, không xóa cache hệ điều hành. 32/32 lần tìm thấy chính hàng truy vấn trong mười kết quả, SHA-256 tệp khớp sau khi đọc. Đây là xác minh lưu và tra cứu. Chưa đo IPC, cơ sở dữ liệu quản lý thẻ hay vẽ UI. Không dùng con số này để suy ra độ chính xác của gợi ý ảnh khác.

## Đánh giá ẩn tên thuật toán

Mã thử `frame-review-v1`. Dùng 90 mã tác phẩm ở tập đánh giá The Met. API vẫn xác nhận public domain, nhan đề và tác giả trùng. Trong đó 17 ảnh khác SHA-256 so với lần lấy trước. Đã tính lại cả hai bảng xếp hạng trên cùng lượt lấy mới và giữ riêng danh sách nguồn. Không so sánh trực tiếp điểm của hai đợt.

Chọn hai ảnh mỗi nhóm theo thứ tự băm mã tác phẩm với tiền tố cố định. Loại chính ảnh mẫu trước khi lấy top 10 mỗi phương pháp. Trộn hai danh sách, gộp ID chung rồi xáo trộn theo từng truy vấn. Có 12 ảnh mẫu, 204 lựa chọn trên 83 tác phẩm. Câu hỏi là ảnh nào người chấm muốn lưu cùng mẫu vào board. Một ảnh chung được tính cho cả hai phương pháp. Điểm P@10 của mỗi phương pháp là số ảnh được chọn trong các danh sách của phương pháp đó chia 120.

Đã kiểm thử đủ 12 lượt ở chiều rộng 320, 736 và 1.024 px, không gửi câu trả lời thử. Chưa có điểm chấm từ artist. Không thay ngưỡng từ chối gợi ý hoặc đưa model vào Frame. Khóa chấm SHA-256 `cd410b571fa0a7afeaf92d62386065d0b8b1f7905c080d3ae4794042e5d8d9c8`.

## Bài thử bổ sung với tác phẩm bảo tàng

Chốt phương pháp trước khi đo. Dùng [danh mục Open Access của The Met](https://github.com/metmuseum/openaccess/tree/183c7833db6b66300c20ea1c7768abe02540ec66) và nhãn chủ đề của bảo tàng. Kiểm tra cờ public domain ở cả danh mục và API của từng tác phẩm. Chọn sáu nhóm gồm vũ công, nội thất, mặt trăng, chim trên đồ sứ, thác nước và chân dung. Loại tác phẩm mang nhiều nhãn trong sáu nhóm. Đối chiếu thêm chất liệu qua phân loại của bảo tàng. Bộ này kiểm tra chủ thể và phong cách đa dạng hơn ảnh hoa, chưa có đánh giá mức hữu ích của từng kết quả do artist sử dụng Frame thực hiện.

- Chia hai tập 90 tác phẩm theo tên tác giả chính, 15 mỗi nhóm. Mỗi tác giả tối đa hai tác phẩm trong một nhóm. Tác giả vô danh dùng mã tác phẩm để chia. Bỏ ảnh trùng nội dung, đảo thứ tự theo seed cố định. Không trộn thư viện hiệu chỉnh với thư viện đánh giá.
- Giữ bốn cách truy vấn và thước đo ban đầu. Ngoài hai ngưỡng gốc, mỗi thuật toán có thêm một ngưỡng tính riêng từ tập hiệu chỉnh. Chọn khoảng cách ở vị trí thứ năm khi xếp tăng dần 90 khoảng cách tới ảnh gần nhất khác nhãn. Với điều kiện so sánh nhỏ hơn nghiêm ngặt, tối đa bốn trong 90 truy vấn hiệu chỉnh có gợi ý sai khi không còn nhãn đúng. Không chỉnh lại theo kết quả đánh giá.
- Để tránh đạt tỷ lệ sai thấp chỉ bằng cách loại hầu hết ảnh, ngưỡng mới phải tìm được ít nhất một ảnh khác đúng nhãn trong top 10 cho ít nhất một nửa truy vấn cùng chủ đề và giữ tỷ lệ tìm nguồn sau lọc. Vẫn áp dụng yêu cầu tăng ít nhất 15 điểm P@10 và giới hạn 10% gợi ý sai. Mọi phép đo chỉ dùng cho QA, không tải model khi chạy Frame.

### Kết quả trên tác phẩm The Met

Chạy `python -B scripts/bench/art_search.py --download --model out/visual-eval/net.onnx --credits out/bench/met-credits-2.jsonl` ngày 13/12/2026. Cần các thư viện của bài thử Flowers. Có 180 SHA-256 khác nhau, mỗi nhóm đủ 15 tác phẩm mỗi tập. Dùng tên đầu trong cột Artist Display Name của CSV để chia. Tác phẩm vô danh và các tác phẩm có nhiều người đóng góp có thể có chung xưởng ở hai tập, ví dụ Meissen Manufactory. Không xem đây là thử nghiệm tổng quát hóa sang toàn bộ tác giả mới. Nguồn và quyền sử dụng theo [The Metropolitan Museum of Art Open Access](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access), chỉ dùng tác phẩm đánh dấu public domain. Ảnh được thu nhỏ, crop và đổi màu trong RAM, không thêm ảnh hay model vào bộ cài.

| 90 truy vấn đánh giá | Frame | MobileNetV2 |
|---|---:|---:|
| P@10 ảnh khác cùng nhãn, trước lọc | 26,78% | 50,78% |
| P@10 bản sao / crop / đổi màu | 34,67 / 26,67 / 34,44% | 56,44 / 58,11 / 55,11% |
| Tìm đúng ảnh nguồn sau crop, trước lọc | 78,89% | 98,89% |
| Gợi ý khi thư viện không có cùng nhãn, ngưỡng gốc | 7,78% | 78,89% |
| Khoảng cách đã hiệu chỉnh | 0,40788 | 0,19421 |
| Gợi ý khi thư viện không có cùng nhãn, sau lọc | 2,22% | 2,22% |
| Tìm thấy ít nhất một ảnh khác cùng nhãn, sau lọc | 2/90 | 8/90 |
| Tìm đúng nguồn bản sao / crop / đổi màu, sau lọc | 100 / 4,44 / 100% | 100 / 78,89 / 95,56% |

MobileNetV2 tăng 24 điểm P@10 trước lọc, nhưng sau lọc cả hai đều dưới mức 45/90. Lượt 10.000 ảnh có trung vị 10,05 ms, p95 11,17 ms, CPU 199,22 giây, private bytes tăng 61,35 MiB sau lượt hiệu chỉnh, chênh lệch hai nửa −0,03 MiB. Chạy cùng lúc với bài video, không dùng con số này để kết luận mức chậm so với lần chạy Flowers. Tiếp tục giữ model ngoài app. Các nhãn chủ đề của bảo tàng chưa thay thế đánh giá bằng mắt của artist về bố cục hay ánh sáng.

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
