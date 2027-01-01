// English is the default and the lookup key; Korean is optional.
const KOREAN = {
  // Glasses
  Watchlist: '관심종목', 'last close': '종가', close: '종가', sessions: '거래일', Loading: '불러오는 중',
  Open: '시가', High: '고가', Low: '저가', Previous: '전일', 'Update failed': '갱신 실패',
  'Loading news': '뉴스를 불러오는 중', 'No related news': '관련 뉴스가 없어요', 'Could not load news': '뉴스를 불러오지 못했어요',
  'Your watchlist is empty': '관심종목이 없어요', 'Long press to ask about a company': '버튼을 길게 눌러 회사를 물어보세요',
  'Preparing the microphone': '마이크 준비 중', Listening: '듣고 있어요', Searching: '찾는 중',
  'Try "Toyota stock price" · Click when done': '예: 도요타 주가 얼마야? · 클릭하면 바로 찾기',
  'Long press to ask again · Click to go back': '길게 눌러 다시 묻기 · 한 번 클릭해 돌아가기',
  // Errors
  'Company not found': '종목을 찾을 수 없어요', 'Cannot reach the quote server': '시세 서버에 연결할 수 없어요',
  'The quote data is invalid': '시세 데이터가 올바르지 않아요', 'Cannot reach Gemini': 'Gemini에 연결할 수 없어요',
  'Gemini free limit reached': 'Gemini 무료 한도를 넘었어요', 'Check your Gemini key': 'Gemini 키를 확인하세요',
  'Gemini error': 'Gemini 오류', 'Could not understand the question': '질문을 이해하지 못했어요',
  'Could not tell which company you mean': '어떤 회사인지 알아듣지 못했어요',
  'This question needs a Gemini key': '이 질문에는 Gemini 키가 필요해요',
  'Add a Gemini key on your phone': '휴대폰에서 Gemini 키를 입력하세요',
  'Microphone permission is needed': '마이크 권한이 필요해요', 'No microphone on this device': '이 기기에서는 마이크를 쓸 수 없어요',
  'Could not process the question': '질문을 처리하지 못했어요', 'Could not draw on the glasses': '안경에 표시하지 못했어요',
  'Could not save': '저장하지 못했어요', 'Could not start. Check permissions and reopen': '시작하지 못했어요. 권한을 확인하고 다시 여세요',
  'Glasses disconnected': '안경 연결이 끊겼어요',
  'Glasses controls are not allowed. Tap a company on the phone instead': '안경 조작 권한이 없어요. 휴대폰에서 종목을 눌러 이동하세요',
  'The watchlist is full': '관심종목이 가득 찼어요',
  // Phone
  Updated: '갱신:', 'Prices are up to date': '이미 최신 종가예요', 'Showing saved prices': '저장된 종가를 보여주는 중',
  Remove: '삭제', 'Saved. Enter a new key to replace it': '저장됨. 바꾸려면 새 키를 입력하세요',
  'Gemini key saved': 'Gemini 키를 저장했어요', 'Gemini key removed': 'Gemini 키를 지웠어요',
  Refresh: '새로고침', 'Connecting to the glasses app': '안경 앱에 연결하는 중', 'Glasses screen': '안경에 표시되는 화면',
  'Find or ask about a company': '회사 찾기 또는 질문', 'How much is Toyota?': '도요타 주가 얼마야?', Search: '조회',
  'Ask through the glasses': '안경에 말하기', 'Add to watchlist': '관심종목에 추가', 'Top news': '주요 뉴스',
  Language: '언어', 'Voice search settings': '음성과 한글 검색 설정', 'Gemini key': 'Gemini 키', Save: '저장', 'Remove key': '키 지우기',
  'Typing a ticker or an English company name needs no key. To ask by voice or in another language, get a free Gemini key at aistudio.google.com.':
    '티커와 영어 회사명은 키 없이 찾을 수 있어요. 한글이나 음성으로 물으려면 aistudio.google.com에서 무료 Gemini 키를 받아 넣으세요.',
  'The key stays in this plugin and is sent only to Google. On the free tier, Google may use and review your questions to improve its products.':
    '키는 이 플러그인에만 보관되고 Google로만 전송돼요. 무료 티어에서는 Google이 질문을 검토하고 서비스 개선에 쓸 수 있어요.',
  'Glasses: long press to ask, turn your head to change company, click for news and chart, double click to refresh.':
    '안경 조작: 길게 눌러 질문, 고개로 종목 이동, 한 번 클릭으로 뉴스와 차트 보기, 두 번 클릭으로 새로고침.',
  'Prices and news: Yahoo Finance. Prices are the last close and may be late or wrong. Not investment advice.':
    '시세와 뉴스: Yahoo Finance. 마지막 거래일 종가이며 지연되거나 틀릴 수 있어요. 투자 권유가 아니에요.',
};

let korean = false;
export const locale = () => (korean ? 'ko-KR' : 'en-US');

// A trailing code such as " (500)" is kept as is.
export function t(text) {
  const [, message, code = ''] = /^(.*?)( \([\w-]+\))?$/s.exec(text);
  return ((korean && KOREAN[message]) || message) + code;
}

const ATTRIBUTES = ['placeholder', 'aria-label'];
const originals = new Map(); // text node or element -> its English text

// Switches the language and translates the static page. Live content, marked
// data-live, is rendered by its owner.
export function setLanguage(language, root) {
  korean = language === 'ko';
  if (!root) return;
  root.ownerDocument.documentElement.lang = korean ? 'ko' : 'en';
  if (!originals.size) {
    for (const element of root.querySelectorAll('*')) {
      if (element.closest('[data-live]')) continue;
      for (const node of element.childNodes) if (node.nodeType === 3 && node.data.trim()) originals.set(node, node.data.trim());
      const named = ATTRIBUTES.filter((name) => element.hasAttribute(name));
      if (named.length) originals.set(element, named.map((name) => [name, element.getAttribute(name)]));
    }
  }
  for (const [node, original] of originals) {
    if (typeof original === 'string') node.data = t(original);
    else for (const [name, value] of original) node.setAttribute(name, t(value));
  }
}
