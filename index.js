// PB&J Sandwich - 조립 담당 (여기엔 로직 넣지 말기)
import { loadSettings } from './modules/settings.js';
import { servePlate } from './modules/plate.js';
import { runInterceptors } from './modules/butterknife.js';
import { init as peanut } from './modules/peanut.js';
import { init as butter } from './modules/butter.js';
import { init as jelly } from './modules/jelly.js';
import { init as toast } from './modules/toast.js';
import { init as crust } from './modules/crust.js';

// 생성 직전에 호출되는 인터셉터 (실행 순서는 butterknife.js 의 runInterceptors 가 정함)
globalThis.pbjInterceptor = async function (chat, contextSize, abort, type) {
    await runInterceptors(chat, contextSize, abort, type);
};

// 모듈 로딩 순서 (위에서 아래로)
const MODULES = { peanut, butter, jelly, toast, crust };

// 한 모듈이 터져도 나머지는 계속 켜지도록 하나씩 격리해서 실행.
// init 이 async 여도 기다리지 않고(원래 동작 유지), 거부(reject)만 잡아서 로그를 남김.
function runModule(name, init) {
    const fail = (e) => console.error(`[PB&J] ${name} init failed`, e);
    try {
        const result = init();
        if (result && typeof result.catch === 'function') result.catch(fail);
    } catch (e) {
        fail(e);
    }
}

jQuery(async () => {
    loadSettings();

    try {
        await servePlate();
    } catch (e) {
        console.error('[PB&J] plate init failed', e);
    }

    for (const [name, init] of Object.entries(MODULES)) {
        runModule(name, init);
    }

    console.log('[PB&J] sandwich ready 🥪');
});
