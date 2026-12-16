const messages = new Map([
  ["상담 필요시간을 선택해 주세요", ["Choose how much time you need", "请选择所需面谈时长"]],
  ["예약 내용 확인·수정", ["Review or change booking", "查看或修改预约"]],
  ["신청정보를 작성해 주세요", ["Complete your details", "请填写申请信息"]],
  ["신청 전 예약 확인", ["Review before submitting", "提交前确认预约"]],
  ["신청 전 예약 내용을 확인해 주세요", ["Check your appointment before submitting", "提交前请确认预约信息"]],
  ["예약 내용 수정", ["Change booking details", "修改预约信息"]],
  ["신청정보 작성 후 예약 신청을 완료해 주세요.", ["Complete your details and submit to confirm your appointment.", "填写申请信息并提交后，预约才会确认。"]],
  ["상담할 과목을 선택해 주세요", ["Choose the course for your appointment", "请选择面谈课程"]],
  ["상담에 필요한 시간을 선택해 주세요", ["Choose how much time you need", "请选择所需面谈时长"]],
  ["상담할 내용의 범위를 고려해 15·30·45분 중 선택해 주세요.", ["Choose 15, 30 or 45 minutes based on what you want to discuss.", "请根据面谈内容选择15、30或45分钟。"]],
  ["핵심 사항 확인", ["Clarify key points", "确认重点"]],
  ["배경 설명과 의견 나누기", ["Explain context and discuss", "说明背景并交流意见"]],
  ["여러 쟁점 함께 검토", ["Review several issues", "一起探讨多个问题"]],
  ["가능한 날짜를 선택해 주세요", ["Choose an available date", "请选择可预约日期"]],
  ["로그인하고 신청정보를 작성해 주세요", ["Sign in and complete your details", "请登录并填写申请信息"]],
  ["선택내용 보기", ["Review your choices", "查看已选内容"]],
  ["Google 로그인", ["Sign in with Google", "使用Google登录"]],

  ["예약 신청 순서", ["Booking steps", "预约步骤"]],
  ["과목 선택", ["Choose course", "选择课程"]],
  ["상담 필요시간 선택", ["Choose duration", "选择面谈时长"]],
  ["가능 날짜 선택", ["Choose available date", "选择可预约日期"]],
  ["시간 선택", ["Choose time", "选择时段"]],
  ["신청정보 작성", ["Enter your details", "填写申请信息"]],
  ["상담 필요시간을 바꾸면 날짜와 시간을 다시 선택해 주세요.", ["After changing the duration, choose your date and time again.", "更改面谈时长后，请重新选择日期和时段。"]],
  ["상담 필요시간과 날짜를 고르면 예약 가능한 시간을 제안합니다.", ["Choose a duration and date to see available times.", "选择面谈时长和日期后，将显示可预约时段。"]],

  ["상담 필요시간", ["Consultation duration", "面谈时长"]],
  ["먼저 상담 필요시간을 선택해 주세요", ["Choose a consultation duration first", "请先选择面谈时长"]],
  ["예약 가능한 상담 시간", ["Available appointment times", "可预约的面谈时段"]],
  ["다른 학생도 신청할 수 있도록, 빈 시간이 이어지는 시간대를 제안합니다.", ["Suggested times keep free time together for other students.", "为方便其他同学预约，系统优先推荐能保留连续空档的时段。"]],
  ["상담 필요시간을 먼저 고른 뒤 예약 가능한 시간 중 선택해 주세요. 예약한 시작 시각은 다른 예약의 취소로 변경되지 않습니다.", ["Choose your duration, then an available time. Your start time stays fixed when another booking is cancelled.", "先选择面谈时长，再选择可预约时段。其他预约取消不会改变你的开始时间。"]],
  ["필요시간을 고르고 시간을 선택해요", ["Choose your duration and time", "选择面谈时长和时段"]],
  ["15·30·45분 중 상담 필요시간을 고른 뒤, 제안된 시작 시각을 선택해 주세요. 과목별로 하루 한 번 신청할 수 있습니다.", ["Choose 15, 30 or 45 minutes, then a suggested start time. One booking per course per day.", "选择15、30或45分钟，再选择推荐的开始时间。每门课程每天限预约一次。"]],
  ["마감은 개인 상담 시각과 관계없이 해당 날짜의 오피스아워 시작 시각을 기준으로 계산합니다.", ["Both deadlines are based on the start of that day’s office hours, regardless of your appointment time.", "两项截止时间都从当天答疑开始时刻计算，与个人面谈时间无关。"]],
  ["상담 길이나 날짜를 바꾸면 예약 가능한 시간을 다시 선택해 주세요.", ["If you change the duration or date, choose an available time again.", "更改时长或日期后，请重新选择可预约时段。"]],
  ["15분 단위로 예약 현황이 표시됩니다.", ["Availability is shown in 15-minute blocks.", "预约情况按15分钟一格显示。"]],
  ["30분은 두 칸, 45분은 세 칸을 사용합니다.", ["30 minutes uses two blocks, 45 minutes uses three.", "30分钟占两格，45分钟占三格。"]],
  ["15·30·45분 선택", ["15 / 30 / 45 minutes", "15 / 30 / 45 分钟"]],
  ["시간 선택 예약", ["Choose your time", "选择时段"]],
  ["상담 필요시간에 맞는 예약 가능 시간을 확인하세요.", ["Check available times for your duration.", "查看符合所选时长的可预约时段。"]],
  ["15분", ["15 minutes", "15分钟"]],
  ["30분", ["30 minutes", "30分钟"]],
  ["45분", ["45 minutes", "45分钟"]],

  ["연락처", ["Phone number", "联系电话"]],
  ["예: 010-1234-5678", ["e.g. +82 10-1234-5678", "例如：+82 10-1234-5678"]],
  ["상담 일정과 관련해 연락 가능한 전화번호를 입력해 주세요.", ["Enter a phone number where you can be reached about your appointment.", "请输入可就面谈安排联系到你的电话号码。"]],
  ["강의실에서 다 나누지 못한 이야기", ["What we didn’t get to talk about in class", "课堂上没来得及聊的话题"]],
  ["과제에서 막힌 대목이나 다음 학기에 해 보고 싶은 일을 들려주세요. 적어 주신 내용을 미리 읽고 면담을 준비하겠습니다.", ["Tell me where you got stuck on an assignment or what you’d like to try next semester. I’ll read your note before we meet.", "可以聊聊做作业时卡住的地方，也可以谈谈下学期想尝试的事。见面前，我会先读一读你的留言，做好准备。"]],
  ["수강 과목 고르기", ["Choose your course", "选择所修课程"]],
  ["배우고 나서야 부족함을 안다.", ["It is through learning that we discover what we lack.", "学然后知不足。"]],
  ["『예기』 학기편", ["Book of Rites · On Learning", "《礼记·学记》"]],
  ["비즈니스시스템분석및설계", ["Business Systems Analysis and Design", "商业系统分析与设计"]],
  ["MIS개론", ["Introduction to MIS", "管理信息系统概论"]],
  ["경영정보학개론", ["Introduction to Management Information Systems", "管理信息系统概论"]],
  ["Office Hours · 교과목별 상담 예약", ["Office Hours · Course appointments", "Office Hours · 课程面谈预约"]],
  ["교과목별 상담 예약", ["Course appointments", "课程面谈预约"]],
  ["예약하기", ["Book a visit", "预约面谈"]],
  ["내 예약", ["My bookings", "我的预约"]],
  ["이용 안내", ["How it works", "预约须知"]],
  ["로그인", ["Sign in", "登录"]],
  ["로그아웃", ["Sign out", "退出登录"]],
  ["담당 교수", ["Meet your instructor", "与任课教师面谈"]],
  ["오피스아워", ["Office hours", "答疑时间"]],
  ["수업·과제, 전공 공부와 진로에 관해 담당 교수와 의논하는 시간입니다.", ["Discuss coursework, your studies or career plans with your instructor.", "在答疑时间，你可以与任课教师讨论课程、作业、专业学习或职业规划。"]],
  ["수강 중인 과목을 선택하고, 예약할 때 함께 살펴볼 내용을 적어 주세요.", ["Choose a course you are taking and describe what you would like to discuss.", "请选择正在修读的课程，并说明本次希望讨论的内容。"]],
  ["한국 시간 KST", ["Korea time (KST)", "韩国时间（KST）"]],
  ["어떤 과목의 상담인가요?", ["Which course is this for?", "你想预约哪门课程的面谈？"]],
  ["개설 교과목을 먼저 선택하면 해당 과목의 오피스아워가 표시됩니다.", ["Select a course to see its office hours.", "选择课程后即可查看该课程的答疑时间。"]],
  ["면담할 날짜를 선택하세요", ["Choose a date", "选择面谈日期"]],
  ["01 — 날짜 선택", ["01 — Date", "01 — 选择日期"]],
  ["상담할 내용을 알려주세요", ["What would you like to discuss?", "你希望讨论什么？"]],
  ["02 — 신청 정보", ["02 — Booking details", "02 — 预约信息"]],
  ["구글 계정으로 간편하게", ["Sign in with Google", "使用 Google 账号登录"]],
  ["개인 구글 계정도 사용할 수 있어요.", ["Personal Google accounts are accepted.", "可以使用个人 Google 账号。"]],
  ["예약 알림은 로그인한 계정의 이메일로 보내드립니다.", ["Booking notices go to the email address you sign in with.", "预约通知将发送至登录账号的邮箱。"]],
  ["예약자 이메일", ["Your email", "预约人邮箱"]],
  ["로그인한 Google 계정으로 예약 접수와 상담 안내를 받습니다.", ["Booking confirmations and office hours updates will go to this address.", "预约确认和面谈通知将发送至此邮箱。"]],
  ["학번", ["Student ID", "学号"]],
  ["이름", ["Name", "姓名"]],
  ["학과", ["Department", "院系"]],
  ["상담 주제", ["Topic", "面谈主题"]],
  ["주제를 선택해 주세요", ["Select a topic", "请选择主题"]],
  ["상담요청사항", ["What you would like to discuss", "希望讨论的内容"]],
  ["수업 관련", ["Coursework", "课程学习"]],
  ["진로 관련", ["Career plans", "职业规划"]],
  ["기타", ["Other", "其他"]],
  ["미지정", ["Unspecified", "未指定"]],
  ["최대 2,000자 · 작성한 내용은 예약 접수 메일에도 포함됩니다.", ["Up to 2,000 characters. Your confirmation email will include this text.", "最多 2,000 字。预约确认邮件将包含你填写的内容。"]],
  ["참고 링크", ["Reference link", "参考链接"]],
  ["선택 · 과제 문서, 작업 화면, 참고 자료 등의 주소", ["Optional · Assignment, work in progress or other material", "选填 · 作业、作品或其他参考资料的链接"]],
  ["비워도 신청할 수 있습니다. 공유 문서는 교수자가 열람할 수 있는지 확인해 주세요.", ["You can leave this blank. If you share a document, give your instructor access.", "可以留空。如分享文档，请确认教师有查看权限。"]],
  ["시간은 신청 순서대로 배정됩니다. 앞 예약이 취소되면 시간이 앞당겨질 수 있으며 이메일로 안내합니다.", ["Slots are assigned in booking order. If a cancellation moves your visit earlier, we’ll email you.", "时段按预约先后分配。如前面的预约取消导致你的面谈提前，我们会通过邮件通知。"]],
  ["신청·변경은 오피스아워 시작 24시간 전에 마감됩니다. 취소는 시작 1시간 전까지 가능합니다. 모든 시각은 한국 시간입니다.", ["Booking and changes close 24 hours before office hours begin. You can cancel up to one hour before they begin. All times are in Korea Standard Time (KST).", "预约和修改在答疑开始前 24 小时截止。取消可办理至答疑开始前 1 小时（含截止时刻）。所有时间均为韩国时间。"]],
  ["예를 들어, 목요일 12:00에 오피스아워가 시작되면 수요일 12:00에 신청·변경이 마감되고, 목요일 11:00까지 취소할 수 있습니다.", ["For example, if Thursday office hours begin at 12:00, booking and changes close Wednesday at 12:00. You can cancel until Thursday at 11:00.", "例如，周四答疑 12:00 开始，预约和修改于周三 12:00 截止，取消可办理至周四 11:00（含 11:00）。"]],
  ["오피스아워 시작 1시간 전까지", ["One hour before office hours begin", "答疑开始前一小时"]],
  ["가능합니다.", [".", "。"]],
  ["상담요청사항과 상담 결과는 면담을 준비하고 상담의 질을 높이기 위해 수집·관리합니다.", ["Your discussion request and consultation outcome are collected and kept to prepare for meetings and improve the quality of advising.", "我们收集并管理你提交的面谈需求和面谈结果，用于准备面谈和提高指导质量。"]],
  ["시간 배정·취소 규칙과 예약 운영 및 상담 품질 향상을 위한 상담기록 수집·관리에 동의합니다.", ["I agree to the scheduling and cancellation rules and to the collection and use of consultation records for booking and improving advising.", "我同意时段分配及取消规则，并同意为管理预约和提高指导质量而收集、管理面谈记录。"]],
  ["예약 신청하기", ["Book a visit", "提交预约"]],
  ["선택한 날의 시간표", ["Schedule for this date", "所选日期的时间表"]],
  ["선착순으로 아래 순서에 배정됩니다.", ["Slots are assigned in booking order.", "时段按预约先后分配。"]],
  ["직접 시간을 고르는 방식이 아닙니다.", ["Your slot is assigned automatically.", "系统将自动分配时段。"]],
  ["접수가 완료되면 배정 시간을 확인해 주세요.", ["Check your assigned time after booking.", "提交预约后，请确认分配的时间。"]],
  ["새로고침 ↻", ["Refresh ↻", "刷新 ↻"]],
  ["편안한 상담을 위한", ["Before your visit", "面谈前"]],
  ["세 가지 안내.", ["Booking guidelines", "预约须知"]],
  ["시간은 순서대로 배정돼요", ["Slots are assigned in order", "按预约顺序分配时段"]],
  ["과목별로 한 날짜에 한 번 신청할 수 있습니다. 취소 후 다시 신청하거나 다른 주로 변경하면 해당 날짜의 마지막 순번을 받습니다.", ["You can book each course once per date. If you rebook or move to another week, you join that date’s queue as a new booking.", "每门课程每天限约一次。取消后重新预约或改至其他周，将按新预约的先后顺序分配时段。"]],
  ["신청·변경과 취소 마감", ["Booking, change and cancellation deadlines", "预约、修改和取消的截止时间"]],
  ["모든 순번에 같은 마감이 적용됩니다. 마감 전 앞 예약이 취소되면 뒤 예약이 앞당겨지고 변경 이메일이 발송됩니다.", ["The deadline is the same for all slots. If an earlier cancellation changes your time, we will email you.", "所有时段的截止时间相同。如前面的预约取消导致你的时间提前，系统将发送邮件通知。"]],
  ["예약 관리는 이 페이지에서", ["Manage your booking here", "在本页面管理预约"]],
  ["접수·변경·취소 알림은 구글 계정 이메일로 발송됩니다. 메일은 발신전용이며, 회신으로 예약을 변경하거나 취소할 수 없습니다.", ["Booking, change and cancellation notices go to your Google email. Replies to these notices cannot change or cancel your booking.", "预约、变更及取消通知将发送至 Google 账号邮箱。通知邮件仅供发送，回复邮件无法变更或取消预约。"]],
  ["예약 변경", ["Edit booking", "修改预约"]],
  ["상담 날짜", ["Date", "面谈日期"]],
  ["다른 주로 옮기면 해당 날짜의 마지막 순번으로 배정됩니다.", ["Moving to another week puts you at the end of that date’s queue.", "改到其他周时，将按新预约顺序分配时段。"]],
  ["변경 내용 저장", ["Save changes", "保存更改"]],
  ["돌아가기", ["Go back", "返回"]],
  ["확인", ["Confirm", "确认"]],
  ["닫기", ["Close", "关闭"]],
  ["예약 날짜", ["Booking dates", "预约日期"]],
  ["주 메뉴", ["Main navigation", "主菜单"]],
  ["수업 명단에 등록된 이름", ["Name on the class roster", "课程名册上的姓名"]],
  ["예: 202600001", ["e.g. 202600001", "例如：202600001"]],
  ["예: 경영학부", ["e.g. Business Administration", "例如：工商管理系"]],
  ["과목을 먼저 선택해 주세요", ["Select a course first", "请先选择课程"]],
  ["일정 미정", ["No date selected", "尚未选择日期"]],
  ["상담 장소는 교수자 안내를 확인해 주세요.", ["Check the location with your instructor.", "请向任课教师确认面谈地点。"]],
  ["오피스아워 확인 ↗", ["View office hours ↗", "查看答疑时间 ↗"]],
  ["현재 개설된 교과목이 없습니다.", ["No courses are currently open.", "目前没有开放的课程。"]],
  ["현재 열린 일정이 없습니다. 과목의 개설 기간을 확인해 주세요.", ["No dates are open. Check the course term.", "目前没有开放的日期，请查看课程开设时间。"]],
  ["현재 신청 가능한 운영 일정이 없습니다.", ["There are no available dates to book.", "目前没有可预约的日期。"]],
  ["운영 일정이 열리면 시간표를 확인할 수 있습니다.", ["The schedule will appear when dates open.", "日期开放后可查看时间表。"]],
  ["신청 마감", ["Booking closed", "预约已截止"]],
  ["신청·변경 마감", ["Booking and change deadline", "预约和修改截止时间"]],
  ["변경 마감", ["Change deadline", "修改截止时间"]],
  ["취소 마감", ["Cancellation deadline", "取消截止时间"]],
  ["변경 기간이 끝났습니다. 취소는 아래 마감 시각까지 가능합니다.", ["Changes have closed. You can still cancel by the deadline below.", "修改已截止。仍可在下列截止时间前取消。"]],
  ["변경과 취소 기간이 끝났습니다.", ["The deadlines to change or cancel have passed.", "修改和取消均已截止。"]],
  ["선택한 날짜의 예약 가능 여부가 바뀌었습니다. 날짜를 다시 선택해 주세요. 작성한 신청정보는 유지됩니다.", ["Availability on that date changed. Choose another date. Your entered details are preserved.", "所选日期的预约状态已变更，请重新选择日期。已填写的信息会保留。"]],
  ["⊘ 미운영", ["⊘ No session", "⊘ 暂停答疑"]],
  ["⊘ 운영 취소 · 미운영", ["Session cancelled", "本次答疑已取消"]],
  ["현재 신청할 수 없습니다", ["Booking unavailable", "当前无法预约"]],
  ["내 상담 예약을 확인하세요", ["View your bookings", "查看我的预约"]],
  ["로그인하면 예약 확인·변경·취소를 할 수 있습니다.", ["Sign in to view, change or cancel a booking.", "登录后可查看、修改或取消预约。"]],
  ["아직 예약이 없어요.", ["No bookings yet.", "暂无预约。"]],
  ["날짜를 고르고 상담요청사항을 남겨주세요.", ["Choose a date and describe what you would like to discuss.", "请选择日期并填写面谈需求。"]],
  ["변경", ["Edit", "修改"]],
  ["취소", ["Cancel", "取消"]],
  ["취소됨", ["Cancelled", "已取消"]],
  ["예약 취소", ["Cancel booking", "取消预约"]],
  ["예약을 취소할까요?", ["Cancel this booking?", "确定取消此预约吗？"]],
  ["예약이 취소되었습니다.", ["Your booking has been cancelled.", "预约已取消。"]],
  ["예약 내용이 변경되었습니다.", ["Your booking has been updated.", "预约已修改。"]],
  ["예약 변경 마감 시간이 지났습니다.", ["The deadline to change this booking has passed.", "此预约已过修改截止时间。"]],
  ["구글 로그인 연결을 준비 중입니다.", ["Google sign-in is being set up.", "正在准备 Google 登录。"]],
  ["구글 로그인 서비스를 불러오지 못했습니다. 연결을 확인하고 새로고침해 주세요.", ["Could not load Google sign-in. Check your connection and refresh.", "无法加载 Google 登录。请检查网络后刷新。"]],
  ["로그인되었습니다. 상담 날짜를 고르고 상담요청사항을 작성해 주세요.", ["Signed in. Choose a date and describe what you would like to discuss.", "已登录。请选择日期并填写面谈需求。"]],
  ["예시", ["Example", "示例"]],
  ["Available", ["Available", "可预约"]],
  ["Booked", ["Booked", "已预约"]],
  ["Closed", ["Closed", "已截止"]],
  ["학생으로 체험", ["Try as student", "学生体验"]],
  ["다른 학생", ["Another student", "另一学生"]],
  ["교수자", ["Instructor", "教师"]],
  ["교수자가 면담 전에 내용을 읽고 준비할 수 있도록, 지금 어떤 상황인지와 이번 상담에서 가장 도움받고 싶은 한 가지를 적어 주세요. 어디서 막혔는지 정확히 모르겠다면 마지막으로 이해한 부분이나 고민이 시작된 장면부터 적어도 좋습니다.", ["Describe your situation and one thing you would like help with. Your instructor will read this before you meet. If you are unsure where you got stuck, start with the last part you understood.", "请写下目前的情况，以及本次面谈最希望获得的一项帮助，方便教师提前准备。如果不清楚从哪里开始遇到困难，可以先写下最后理解的部分。"]],
  ["어느 수업 내용이나 과제를 보고 있나요? 어디까지 이해하거나 시도했고, 어느 대목에서 판단이 어려웠는지 적어 주세요. 교안 쪽수, 과제 항목, 작성한 초안이 있으면 교수가 같은 부분을 미리 살펴볼 수 있습니다.", ["Which lesson or assignment are you working on? Describe what you tried and where you were unsure. A page number, assignment item or draft can help your instructor prepare.", "你在学习哪部分内容或完成哪项作业？请说明已尝试的方法和拿不准的地方。提供教材页码、作业题目或草稿有助于教师提前准备。"]],
  ["인터뷰 발언에서 불편한 점까지는 찾았습니다. 그런데 “예약 변경이 번거롭다”는 말을 요구사항으로 옮기려니 바로 “변경 버튼 추가”부터 떠오릅니다. 제가 쓴 두 문장을 같이 보고, 요구사항과 해결책을 구분하는 기준을 알고 싶습니다.", ["I found a problem in an interview, but I keep jumping from “changing a booking is inconvenient” to “add a change button.” Could we review my two sentences and distinguish a requirement from a solution?", "我从访谈中找到了用户的不便，但看到“修改预约很麻烦”就想到“添加修改按钮”。希望一起看看我写的两句话，了解如何区分需求和解决方案。"]],
  ["지금 어떤 선택을 앞두고 있나요? 관심 분야나 해본 경험을 간단히 소개하고, 교수와 무엇을 비교하거나 점검하고 싶은지 적어 주세요. 아직 희망 직무가 없다면 흥미를 느낀 경험 하나에서 시작해도 좋습니다.", ["Which decision are you facing? Describe an interest or experience and what you would like to compare. If you are unsure of a career direction, start with an activity you enjoyed.", "你目前面临什么选择？请介绍相关兴趣或经历，以及希望比较或确认的事项。如果还没有明确的职业方向，可以从一次感兴趣的经历谈起。"]],
  ["팀 프로젝트에서 사용자 인터뷰를 맡았을 때 가장 재미있었습니다. 서비스 기획과 데이터 분석 중 어느 쪽을 더 탐색할지 고민입니다. 다음 학기에 어떤 과목이나 활동을 해보면 제 적성을 판단하는 데 도움이 될지 의논하고 싶습니다.", ["I enjoyed interviewing users for a team project. I am deciding between service planning and data analysis. Which classes or activities could help me explore both next semester?", "小组项目中我最喜欢访谈用户。我正在服务策划和数据分析之间考虑，希望讨论下学期可以通过哪些课程或活动了解自己更适合哪个方向。"]],
  ["어떤 일을 계기로 상담을 신청하게 되었나요? 교수가 미리 알아두면 좋을 상황과, 만나서 함께 정리하고 싶은 점을 적어 주세요. 개인적인 사정은 면담 때 말씀하셔도 됩니다.", ["What prompted you to book a meeting? Share the context your instructor needs and one thing you would like to work through. Personal details can wait until the meeting.", "什么事情让你想预约面谈？请说明教师提前需要了解的背景，以及希望共同梳理的事项。个人情况可以留到面谈时再说。"]],
  ["복학 후 첫 학기인데 여러 과목의 마감이 겹치면서 과제를 두 번 늦게 냈습니다. 이번 달 일정표를 가져갈 테니, 밀린 과제와 다음 과제 중 무엇부터 손댈지 같이 정리하고 싶습니다.", ["This is my first term back. I missed two deadlines when assignments overlapped. I will bring my schedule so we can discuss how to prioritise overdue and upcoming work.", "复学后多门课程的截止日期重叠，我已经两次迟交作业。我想带上这个月的日程，一起讨论如何安排积压和即将截止的作业。"]]
]);

export let language = 'ko';
try { setLanguage(localStorage.getItem('office-hours-language') || 'ko'); } catch {}
export function setLanguage(value) {
  language=['ko','en','zh-CN'].includes(value)?value:'ko';
  document.documentElement.lang=language;
  try {localStorage.setItem('office-hours-language',language);} catch {}
}
export const choose=(ko,en,zh)=>language==='en'?en:language==='zh-CN'?zh:ko;
export function t(source){
  const pair=messages.get(source);
  return pair?choose(source,...pair):source;
}

export function studentError(error={}, cancelling=false) {
  const options={
    INVALID_FIELDS:['Check your student ID, name, department and discussion request.','请检查学号、姓名、院系和面谈需求。'],
    INVALID_DURATION:['Choose 15, 30 or 45 minutes.','请选择15、30或45分钟。'],
    SLOT_UNAVAILABLE:['This time is no longer available. Choose another suggested time.','该时段已无法预约，请重新选择推荐时段。'],
    INVALID_PHONE:['Enter a valid contact phone number.','请输入有效的联系电话。'],
    INVALID_TOPIC:['Select a topic.','请选择面谈主题。'],
    INVALID_LINK:['Use an http:// or https:// link.','请使用 http:// 或 https:// 链接。'],
    DUPLICATE:['You already have a booking on this date.','你在这一天已有预约。'],
    FULL:['All slots are booked. Choose another date.','所有时段已约满，请选择其他日期。'],
    CLOSED:cancelling
      ?['Cancellation closes one hour before office hours begin.','取消可办理至答疑开始前 1 小时（含截止时刻）。']
      :['Booking and changes close 24 hours before office hours begin.','预约和修改在答疑开始前 24 小时截止。'],
    DAY_CLOSED:['There is no session on this date.','这一天不开放面谈。'],
    INVALID_DATE:['Choose an open date for this course.','请选择该课程开放的日期。'],
    STALE:['Your booking changed. Refresh and try again.','预约已变更，请刷新后重试。'],
    AUTH_REQUIRED:['Sign in to continue.','请先登录。'],
    PROFILE_REQUIRED:['Register your student details before applying.','请先登记学生基本信息。'],
    PROFILE_LOCKED:['Your registered student details changed. Review them and try again.','登记的学生信息已更改，请确认后重试。'],
    DUPLICATE_STUDENT:['This student ID is already registered. Sign in with your original account or contact your instructor.','此学号已登记。请使用原账号登录或联系老师。'],
    STUDENT_NUMBER:['Enter a student ID with 4–20 digits.','请输入 4～20 位数字的学号。'],
    AGREEMENT:['Confirm the student information notice before registering.','请确认学生信息说明后再登记。'],
    LOGIN_FAILED:['Google sign-in failed. Please try again.','Google 登录失败，请重试。'],
    CSRF:['Refresh the page and try again.','请刷新页面后重试。']
  };
  return choose(error?.message||'요청을 처리하지 못했습니다.',...(options[error?.code]||['Could not complete this request. Refresh the page and try again.','未能完成请求，请刷新页面后重试。']));
}

// Capture only initial interface copy. Student submissions and professor-authored text are never traversed.
const staticLabels=[];
const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
while(walker.nextNode()){
  const node=walker.currentNode;
  if(!node.parentElement||node.parentElement.closest('#admin,#language-picker,#feedback-dialog,#assignment-dialog,#course-dialog'))continue;
  const original=node.textContent;
  if(messages.has(original.trim()))staticLabels.push(()=>{node.textContent=original.replace(original.trim(),()=>t(original.trim()));});
}
for(const el of document.querySelectorAll('[placeholder],[aria-label],[alt]')){
  for(const attr of ['placeholder','aria-label','alt']){
    const value=el.getAttribute(attr);
    if(messages.has(value))staticLabels.push(()=>el.setAttribute(attr,t(value)));
  }
}
export function translateInterface(){
  document.title=t('Office Hours · 교과목별 상담 예약');
  for(const apply of staticLabels)apply();
  for(const b of document.querySelectorAll('[data-lang]'))b.setAttribute('aria-pressed',String(b.dataset.lang===language));
}
