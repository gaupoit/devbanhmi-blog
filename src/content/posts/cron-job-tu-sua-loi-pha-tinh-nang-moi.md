---
title: "Tính năng mới hợp lệ, nhưng cron job hằng đêm thì không biết"
date: 2026-12-10
tags: [lessons-learned, cron, invariant, zoom, debugging, ai-agent]
category: Lessons Learned
excerpt: "Tôi cho hai buổi họp dùng chung một Zoom meeting, rào chắn đủ chỗ, test xanh hết. Rồi một job chạy lúc nửa đêm, viết từ nhiều năm trước, lặng lẽ tách chúng ra lại."
---

Có một kiểu bug mà test không bao giờ bắt được: code mới đúng, code cũ cũng đúng, nhưng code cũ đúng theo **luật cũ**.

## Bối cảnh

Hệ thống tôi làm có các buổi *group call*: mỗi buổi là một dòng `event` trong database, gắn với một Zoom meeting (`zoom_meeting_id`, `join_url`, `host_url`). Suốt nhiều năm, hệ thống ngầm giữ một luật không ai ghi ra: **mỗi event có một Zoom meeting riêng, do chính coach của event đó làm host.**

Rồi có yêu cầu mới: hai coach cùng dẫn một buổi, mỗi người một danh sách học viên, nhưng tất cả vào **chung một phòng Zoom**. Cách làm:

- Coach B có event riêng (học viên riêng, điểm danh riêng), nhưng trỏ vào **cùng** `zoom_meeting_id` của coach A.
- Meeting vẫn thuộc về coach A. `host_url` của coach B được đặt bằng **join URL**, không phải start URL của A, vì start URL có token `zak` sẽ cho B đăng nhập bằng tài khoản host của A.
- Webhook của Zoom chỉ gửi meeting id, nên tôi thêm logic định tuyến: người tham gia thuộc event nào thì gắn vào event đó.

Tôi rà và thêm rào chắn ở những chỗ có thể "sửa" meeting: webhook khi meeting bị sửa trên Zoom, đồng bộ lịch, job dọn dẹp khi học viên rời coach. Test đầy đủ, review xong, lên production.

## Chuyện gì xảy ra

Hơn một tuần sau, team vận hành báo: *"Zoom ID khác nhau, coach và học viên vào nhầm phòng."*

Hai event của buổi đó, vốn phải chung một meeting, giờ mỗi cái một meeting. Event của coach B có `zoom_meeting_id` mới tinh, và `host_url` là một **start URL có `zak=`**.

Chi tiết cuối là manh mối quan trọng nhất. Script tạo event liên kết **không bao giờ** ghi start URL, nó luôn ghi join URL. Vậy sau khi script chạy xong, có thứ gì đó đã tạo một meeting mới và ghi đè lên.

## Thủ phạm: một job "tự sửa lỗi" chạy lúc nửa đêm

Tìm mọi chỗ gọi API tạo meeting, tôi ra một scheduler cũ chạy hằng ngày lúc 00:00 UTC. Logic của nó, rút gọn:

```ts
for (const event of upcomingCalls(next3Days)) {
  const meeting = await zoom.get(event.zoomMeetingId);
  if (meeting.hostEmail !== hostOf(event).email) {
    // "Meeting không phải của coach này -> tạo lại cho đúng"
    const fresh = await zoom.createMeeting({ scheduleFor: hostOf(event).email, ... });
    await db.events.update(event.id, {
      zoomMeetingId: fresh.id,
      joinUrl: fresh.join_url,
      hostUrl: fresh.start_url,
    });
  }
}
```

Theo luật cũ, job này hoàn toàn đúng: host của meeting khác coach của event tức là dữ liệu hỏng, tạo lại là phải. Theo luật mới, event của coach B **luôn luôn** "sai" theo định nghĩa đó, vì meeting cố ý thuộc về coach A. Nên khi buổi học vào cửa sổ 3 ngày, job "sửa" nó: tạo phòng mới cho coach B và tách học viên của B ra khỏi phòng chung.

Job không lỗi gì, không exception, không alert. Nó làm đúng việc nó được viết ra để làm.

## Vì sao tôi bỏ sót

Lúc thêm rào chắn, tôi nghĩ theo hướng **"ai có thể thay đổi meeting?"** và tìm các request handler, webhook, các luồng người dùng bấm. Job này không nằm trên luồng nào. Nó chỉ xuất hiện trong danh sách cron của hạ tầng (Terraform) và một file trong thư mục `schedulers/` mà không ai mở suốt nhiều năm.

Test cũng không cứu được: test của tính năng mới chạy với data mới, còn job cũ có test riêng (hoặc không có) với data kiểu cũ. Không test nào chạy **cả hai cùng lúc theo thời gian**.

## Cách sửa

Bản sửa chỉ có 8 dòng: job bỏ qua mọi meeting đang được nhiều coach dùng chung (dùng lại đúng hàm kiểm tra mà các rào chắn khác đã dùng):

```ts
if (await isMeetingUsedByDifferentCoaches(event.zoomMeetingId)) {
  continue; // meeting dùng chung: host khác coach là cố ý
}
```

Cùng một test: dựng một event liên kết, chạy job, khẳng định không có meeting nào được tạo. Tôi chạy test này **không có** bản sửa trước để chắc nó đỏ, rồi mới thêm bản sửa cho nó xanh.

Trước khi deploy, tôi chạy một truy vấn chỉ đọc trên production để xem trong 3 ngày tới guard sẽ bỏ qua những meeting nào, phòng trường hợp bỏ qua nhầm meeting không phải dùng chung. Kết quả: không có dòng nào bất thường.

## Bài học

**1. Tính năng phá một luật ngầm thì phải đi tìm mọi kẻ đang "bảo vệ" luật đó.**
Câu hỏi đúng không phải "ai gọi API này?" mà là **"ai đang tin rằng điều X luôn đúng, và sẽ 'sửa' dữ liệu khi X sai?"** Thường đó là các job đối soát, tự sửa, dọn dẹp, đồng bộ. Hãy grep cả thư mục scheduler **và** danh sách cron trong hạ tầng, không chỉ code của request.

**2. Dữ liệu lạ là dấu vân tay.**
Script của tôi không bao giờ ghi start URL. Thấy start URL trên dòng đó là biết ngay có một kẻ ghi thứ hai, và chỉ cần tìm ai gọi API tạo meeting. Khi viết script sửa dữ liệu, cố ý để lại một dấu hiệu nhận biết (giá trị đặc trưng, cột đánh dấu) sẽ giúp lần debug sau rất nhiều.

**3. Kiểm tra mình đang nhìn vào database nào.**
Lúc điều tra, công cụ truy vấn mà agent AI của tôi dùng trả về "không tìm thấy event". Hoá ra nó được cấu hình trỏ vào môi trường QA. Một kết quả rỗng trông y như một kết quả sạch. Giờ trước mọi câu hỏi về dữ liệu production, tôi chạy một truy vấn xác nhận danh tính: host, `pg_is_in_recovery()` (có phải replica không), và `max(created_at)` để biết dữ liệu mới tới đâu.

**4. Đọc production bằng replica, ở chế độ chỉ đọc.**
Các truy vấn kiểm tra đều chạy trên read replica với `default_transaction_read_only=on`. Phần sửa dữ liệu được viết sẵn trong transaction, có câu `SELECT` kiểm tra trước khi `COMMIT`. Dù vậy, chạy nó vẫn là quyết định của người, không phải của agent.

---

*Tóm lại: lần sau thêm một tính năng làm thay đổi "luật chơi" của dữ liệu, hãy hỏi thêm một câu trước khi merge: **lúc nửa đêm có ai sẽ nghĩ dữ liệu này hỏng và tự tay "sửa" nó không?***
