import {fail} from './rules.mjs';

export const topics = ['수업 관련', '진로 관련', '기타'];
export const defaultGuidance = {
  version: 0,
  common: '교수자가 면담 전에 내용을 읽고 준비할 수 있도록, 지금 어떤 상황인지와 이번 상담에서 가장 도움받고 싶은 한 가지를 적어 주세요. 어디서 막혔는지 정확히 모르겠다면 마지막으로 이해한 부분이나 고민이 시작된 장면부터 적어도 좋습니다.',
  entries: {
    '수업 관련': {
      guide: '어느 수업 내용이나 과제를 보고 있나요? 어디까지 이해하거나 시도했고, 어느 대목에서 판단이 어려웠는지 적어 주세요. 교안 쪽수, 과제 항목, 작성한 초안이 있으면 교수가 같은 부분을 미리 살펴볼 수 있습니다.',
      example: '인터뷰 발언에서 불편한 점까지는 찾았습니다. 그런데 “예약 변경이 번거롭다”는 말을 요구사항으로 옮기려니 바로 “변경 버튼 추가”부터 떠오릅니다. 제가 쓴 두 문장을 같이 보고, 요구사항과 해결책을 구분하는 기준을 알고 싶습니다.'
    },
    '진로 관련': {
      guide: '지금 어떤 선택을 앞두고 있나요? 관심 분야나 해본 경험을 간단히 소개하고, 교수와 무엇을 비교하거나 점검하고 싶은지 적어 주세요. 아직 희망 직무가 없다면 흥미를 느낀 경험 하나에서 시작해도 좋습니다.',
      example: '팀 프로젝트에서 사용자 인터뷰를 맡았을 때 가장 재미있었습니다. 서비스 기획과 데이터 분석 중 어느 쪽을 더 탐색할지 고민입니다. 다음 학기에 어떤 과목이나 활동을 해보면 제 적성을 판단하는 데 도움이 될지 의논하고 싶습니다.'
    },
    '기타': {
      guide: '어떤 일을 계기로 상담을 신청하게 되었나요? 교수가 미리 알아두면 좋을 상황과, 만나서 함께 정리하고 싶은 점을 적어 주세요. 개인적인 사정은 면담 때 말씀하셔도 됩니다.',
      example: '복학 후 첫 학기인데 여러 과목의 마감이 겹치면서 과제를 두 번 늦게 냈습니다. 이번 달 일정표를 가져갈 테니, 밀린 과제와 다음 과제 중 무엇부터 손댈지 같이 정리하고 싶습니다.'
    }
  }
};

export function validateGuidance(input) {
  function text(value, optional=false) {
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > 2000)
      fail(400,'INVALID_GUIDANCE','안내문은 1~2,000자로 작성해 주세요. 예시는 비워 둘 수 있습니다.');
    return value.trim();
  }
  const common = text(input.common);
  const entries = Object.fromEntries(topics.map(topic => {
    const entry = input.entries?.[topic];
    return [topic,{guide:text(entry?.guide),example:text(entry?.example,true)}];
  }));
  return {common,entries};
}
