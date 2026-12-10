# Office Hours

## 서비스 소개

Office Hours는 대학 수업에서 **상담 예약과 유고결석 신고**를 한곳에서 처리하는 서비스입니다.

- **학생**은 Google 계정으로 로그인해 과목별 상담을 예약·변경·취소하고, 유고결석을 신고해 증빙 PDF를 제출할 수 있습니다. 예약과 신고 처리 결과는 이메일로 안내받습니다.
- **교수자**는 과목별 상담 시간과 장소를 설정하고, 상담 요청과 기록을 관리합니다. 유고결석 증빙을 검토해 보완을 요청하거나, 출결 반영 여부를 학생에게 안내할 수 있습니다.

[운영 사이트 보기](https://officehour-of-daniel.vercel.app/)

## About the service

Office Hours helps university students and instructors manage office-hour appointments and excused absence requests in one place.

- **Students** sign in with Google to book, reschedule, or cancel an appointment for a course. They can also report an absence, submit a supporting PDF, and receive appointment updates and absence decisions by email.
- **Instructors** set office-hour times and locations for each course and manage appointment requests and notes. They can review supporting documents, request additional information, and notify students of the outcome.

[Visit the live site](https://officehour-of-daniel.vercel.app/)

## 로컬에서 체험하기

Node.js 22.13 이상과 npm이 필요합니다. 저장소를 내려받은 뒤 프로젝트 폴더에서 실행합니다.

```sh
npm ci
npm run preview
```

[http://localhost:4179](http://localhost:4179)에서 가상 계정으로 예약 화면을 체험할 수 있습니다. 미리보기에서는 실제 메일·캘린더 연동과 유고결석 접수가 꺼져 있습니다.

```sh
npm run check
npm test
npm run build:vercel
```

## 독립 사이트 운영하기

1. Node.js 서버에 프로젝트를 설치합니다. `.env.example`을 서버의 `.env`로 복사하고, 새 사이트의 HTTPS 주소를 `APP_ORIGIN`에 넣습니다. `DATABASE_PATH`는 재시작 후에도 유지되는 디스크의 쓰기 가능한 경로로 잡고 백업합니다. `npm start`로 실행하며 한 SQLite DB를 한 앱 인스턴스가 운영합니다.
2. [Google Cloud의 웹 로그인 설정](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)에 따라 새 웹 OAuth 클라이언트를 만들고, 그 클라이언트 ID를 `GOOGLE_CLIENT_ID`에 넣습니다. Google 설정의 **승인된 자바스크립트 출처**에 새 사이트의 HTTPS 출처를 등록합니다. `ADMIN_EMAILS`에 교수자 Google 계정 이메일을 넣으면 해당 계정으로 교수자 화면을 이용할 수 있습니다.
3. 한 HTTPS 주소에서 프런트엔드와 API를 모두 서비스하는 경우 HTTPS 리버스 프록시를 Node.js 서버에 연결하고 `API_PROXY_SECRET`은 비워둡니다. Vercel을 프런트엔드로 사용할 경우 Vercel의 `BACKEND_ORIGIN`에 백엔드 HTTPS 주소를 넣고, 백엔드와 Vercel 설정에 같은 32자 이상의 무작위 `API_PROXY_SECRET`을 지정합니다.
4. 교수자로 로그인해 개설 과목과 운영 시간·장소를 설정합니다. 기본 과목은 교수자 화면에서 수정할 수 있습니다.

### Google 메일, 캘린더, 유고결석

- 메일과 캘린더 연동은 운영자 계정으로 서버의 `gog`에 각각 권한을 부여한 후 켭니다. 메일은 `MAIL_MODE=gog`, `GOG_EXECUTABLE`, `MAIL_ACCOUNT`를 설정하고 `PROFESSOR_DIGEST_TO`를 운영자의 수신 주소로 지정합니다. 캘린더는 `CALENDAR_MODE=gog`, `CALENDAR_ACCOUNT`, `CALENDAR_ID`를 설정합니다.
- 유고결석을 켜려면 메일 연동, 운영자만 접근할 수 있는 Google Drive 저장 폴더, 서버의 PDF 검사기가 필요합니다. `ABSENCE_SCANNER_EXECUTABLE`에는 PDF 경로를 인수로 받는 실행 파일의 절대 경로를 지정합니다. 정상 파일은 종료 코드 0, 위험한 파일은 1, 손상되었거나 암호로 잠긴 파일은 3을 반환해야 합니다. 배포 환경에 맞게 QPDF와 악성코드 검사기 등을 연결하세요.
- 브라우저에서 Drive로 직접 제출을 받으려면 `ABSENCE_DIRECT_DRIVE=true`와 함께 전용 OAuth 자격증명, 서로 분리된 비공개 임시 폴더와 보관 폴더를 설정합니다. 변수 목록은 `.env.example`에 있습니다. 실제 자격증명은 서버 환경에 보관하세요.
