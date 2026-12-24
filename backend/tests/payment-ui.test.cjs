const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function kiosk(fetch) {
    const events = {addEventListener() {}};
    const source = fs.readFileSync(path.join(__dirname, '../../frontend/js/app.js'), 'utf8');
    const App = vm.runInNewContext(source + '\nHackyPayApp', {
        document: events, window: events, fetch, AbortSignal
    });
    return Object.assign(Object.create(App.prototype), {
        apiBaseUrl: '/api', _checkoutRunId: 0, cart: [{}], payCancelBtn: {},
        payTotal: {}, payItemCount: {}, showScreen() {}, _setPaymentPhase() {},
        _setPayStatus(message) { this.message = message; },
        _finishCheckout(success) { this.result = success; },
        _sleep: async () => {}
    });
}

const request = {attempt_id: 'abc', total_amount: 5};
const response = data => ({ok: true, json: async () => data});

test('lost submit response, delayed transaction and missing reference never imply success', async () => {
    let posts = 0, checks = 0;
    const app = kiosk(async url => {
        assert.equal(app.result, undefined);
        if (url === '/api/checkout') {
            posts++;
            throw new Error('offline');
        }
        checks++;
        if (checks === 1) return response({state: 'SUCCESSFUL'});
        if (checks <= 42) return response({state: 'PENDING'});
        assert.match(app.message, /Do not pay again/);
        return response({state: 'SUCCESSFUL', transaction_id: 'tx'});
    });
    await app._trackPayment(request, true);
    assert.equal(posts, 1);
    assert.equal(checks, 43);
    assert.equal(app.result, true);
});

test('resume only checks and a cancellation request waits for the final result', async () => {
    let checks = 0;
    const urls = [];
    const app = kiosk(async url => {
        urls.push(url);
        if (url.endsWith('/cancel')) return response({state: 'CANCELLING'});
        return response({state: ++checks === 1 ? 'PENDING' : 'CANCELLED'});
    });
    app.currentScreen = 'payment';
    app._sleep = async () => {
        await app.cancelCheckout();
        assert.equal(app.result, undefined);
        assert.equal(app._checkoutActive, true);
    };
    await app._trackPayment(request, false);
    assert.equal(app.result, false);
    assert.deepEqual(urls.map(url => url.split('/').pop()), ['check','cancel','check']);
});

test('idle expiry clears a cart only after checkout has finished', () => {
    const app = kiosk();
    let cleared = false;
    Object.assign(app, {
        _checkoutActive: true, lastActivity: Date.now() - 121000,
        idleWarning: {close() {}}, closeModal() {}, showToast() {},
        updateCartDisplay() { cleared = true; }
    });
    app.checkIdle();
    assert.equal(app.cart.length, 1);
    app._checkoutActive = false;
    app.checkIdle();
    assert.equal(cleared, true);
    assert.equal(app.cart.length, 0);
});

test('measured prices round per item before multiplying quantity', () => {
    const app = kiosk();
    app.currentItemType = {pricing: {mode: 'duration', rate_pence: 100}};
    assert.equal(app.pence(10), 17);
    app.cart = [{price: 0.17, quantity: 3}, {price: 0.10, quantity: 2}];
    assert.equal(app.itemCount(), 5);
    assert.equal(app.cartTotalPence(), 71);
    app.currentItemType.pricing = {mode: 'weight', rate_pence: 3};
    assert.equal(app.pence(20), 60);
});
