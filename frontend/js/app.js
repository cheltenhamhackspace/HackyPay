class HackyPayApp {
    constructor() {
        this.apiBaseUrl = '/api';
        this.cart = [];
        this.currentItemType = null;
        this.entry = '';

        // Screen state machine: 'items' | 'cart' | 'payment' | 'done'
        this.currentScreen = 'items';

        this._checkoutActive = false;
        this._checkoutRunId = 0;
        this._doneTimer = null;

        this.initializeElements();
        this.bindEvents();
        this.setupIdleTimer();
        this.readerBadge = document.getElementById('readerBadge');
        this.readerBadge.onclick = () => this.checkReader();
        setInterval(() => this.checkReader(), 30000);
        this.loadItemTypes();
        this.checkSystemHealth();
        this.verifyBrandFont();
        const saved = localStorage.getItem('hackypay.payment');
        if (saved) {
            const request = JSON.parse(saved);
            this.cart = request.items;
            this.updateCartDisplay();
            this._trackPayment(request, false);
        }

        this.checkReader();
        this.log('System initialized');
    }

    initializeElements() {
        // Screens (SPA state machine)
        this.screens = {
            items: document.getElementById('screenItems'),
            cart: document.getElementById('screenCart'),
            payment: document.getElementById('screenPayment'),
            done: document.getElementById('screenDone')
        };

        // Item selection
        this.itemTypesGrid = document.getElementById('itemTypesGrid');

        // Bottom bar (items + cart screens)
        this.bottomBar = document.getElementById('bottomBar');
        this.cartSummaryBtn = document.getElementById('cartSummaryBtn');
        this.cartCount = document.getElementById('cartCount');
        this.cartTotal = document.getElementById('cartTotal');
        this.checkoutBtn = document.getElementById('checkoutBtn');

        // Cart screen
        this.cartBackBtn = document.getElementById('cartBackBtn');
        this.clearCartBtn = document.getElementById('clearCartBtn');
        this.cartItems = document.getElementById('cartItems');

        // Payment screen
        this.payTotal = document.getElementById('payTotal');
        this.payItemCount = document.getElementById('payItemCount');
        this.payWaiting = document.getElementById('payWaiting');
        this.payStatus = document.getElementById('payStatus');
        this.payFailure = document.getElementById('payFailure');
        this.payFailureMsg = document.getElementById('payFailureMsg');
        this.payRetryBtn = document.getElementById('payRetryBtn');
        this.payBackBtn = document.getElementById('payBackBtn');
        this.payCancelBtn = document.getElementById('payCancelBtn');

        // Done screen
        this.doneAmount = document.getElementById('doneAmount');
        this.doneCountdown = document.getElementById('doneCountdown');
        this.doneContinueBtn = document.getElementById('doneContinueBtn');

        // Status + log (desktop-only surfaces)
        this.statusMessage = document.getElementById('statusMessage');
        this.logContent = document.getElementById('logContent');
        this.systemStatus = document.getElementById('systemStatus');

        // Modal elements
        this.itemModal = document.getElementById('itemModal');
        this.modalItemType = document.getElementById('modalItemType');
        this.priceDisplay = document.getElementById('priceDisplay');
        this.modalClose = document.getElementById('modalClose');
        this.modalCancel = document.getElementById('modalCancel');
        this.modalAdd = document.getElementById('modalAdd');

        // Toast + brand font warning
        this.toast = document.getElementById('toast');
        this.toastText = document.getElementById('toastText');
        this.fontWarning = document.getElementById('fontWarning');
    }

    bindEvents() {
        // Kiosk touchscreen: suppress long-press context menus (save-image/copy UI)
        document.addEventListener('contextmenu', (e) => e.preventDefault());

        // Screen navigation
        this.cartSummaryBtn.addEventListener('click', () => this.showScreen('cart'));
        this.cartBackBtn.addEventListener('click', () => this.showScreen('items'));
        this.checkoutBtn.addEventListener('click', () => this.processCheckout());

        // Cart screen
        this.clearCartBtn.addEventListener('click', () => this.clearCart());

        // Payment screen
        this.payCancelBtn.addEventListener('click', () => this.cancelCheckout());
        this.payRetryBtn.addEventListener('click', () => this.retryCheckout());
        this.payBackBtn.addEventListener('click', () => this.showScreen('items'));

        // Done screen
        this.doneContinueBtn.addEventListener('click', () => this.finishDone());

        // Modal events
        this.modalClose.addEventListener('click', () => this.closeModal());
        this.modalCancel.addEventListener('click', () => this.closeModal());
        this.modalAdd.addEventListener('click', () => this.addItemToCart());

        // Keypad events
        document.querySelectorAll('.keypad-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const digit = e.target.dataset.digit;
                const action = e.target.dataset.action;

                if (action === 'clear') {
                    this.clearPrice();
                } else if (digit) {
                    this.addDigit(digit);
                }
            });
        });

        // Close modal on overlay click
        this.itemModal.addEventListener('click', (e) => {
            if (e.target === this.itemModal) {
                this.closeModal();
            }
        });

        // Toast + font warning: tap to dismiss
        this.toast.addEventListener('click', () => this.hideToast());
        this.fontWarning.addEventListener('click', () => {
            this.fontWarning.classList.remove('visible');
        });

        // Keyboard support
        document.addEventListener('keydown', (e) => {
            if (this.idleWarning.open) return;
            if (this.itemModal.classList.contains('active')) {
                if (e.key >= '0' && e.key <= '9') {
                    this.addDigit(e.key);
                } else if (e.key === '.') {
                    this.addDigit('.');
                } else if (e.key === 'Backspace' || e.key === 'Delete') {
                    this.clearPrice();
                } else if (e.key === 'Enter') {
                    this.addItemToCart();
                } else if (e.key === 'Escape') {
                    this.closeModal();
                }
            } else if (this.currentScreen === 'payment' && e.key === 'Escape') {
                this.cancelCheckout();
            } else if (this.currentScreen === 'done' && (e.key === 'Enter' || e.key === ' ')) {
                this.finishDone();
            }
        });
    }

    // ------------------------------------------------------------
    // Screen state machine
    // ------------------------------------------------------------
    showScreen(name) {
        if (this.currentScreen === 'payment' && this._checkoutActive) return;

        // Leaving DONE stops the auto-return countdown
        if (this.currentScreen === 'done' && name !== 'done') {
            this._clearDoneTimer();
        }

        this.hideToast();
        this.currentScreen = name;
        document.body.dataset.screen = name;
        for (const [key, el] of Object.entries(this.screens)) {
            el.classList.toggle('active', key === name);
        }

        if (name === 'cart') {
            this.cartItems.scrollTop = 0;
        }
    }

    _itemCountText(count) {
        return count === 1 ? '1 item' : `${count} items`;
    }

    // ------------------------------------------------------------
    // Backend: item types + health
    // ------------------------------------------------------------
    async checkReader() {
        if (this.checkingReader || this._checkoutActive || document.hidden) return;
        this.checkingReader = true;
        let label = 'Reader unknown';
        try {
            const response = await fetch(this.apiBaseUrl + '/reader/status', {
                signal: AbortSignal.timeout(12000)
            });
            if (response.ok) {
                const reader = await response.json();
                if (reader.online) label = reader.state === 'IDLE' ? 'Reader ready' : 'Reader busy';
                else if (reader.state !== 'UNKNOWN') label = 'Reader offline';
            }
        } catch {
            // A failed status query does not establish whether checkout is possible.
        } finally {
            this.readerBadge.textContent = label;
            this.readerBadge.classList.toggle('ready', label === 'Reader ready');
            this.checkingReader = false;
        }
    }

    setupIdleTimer() {
        this.idleWarning = document.getElementById('idleWarning');
        this.lastActivity = Date.now();
        const reset = () => { this.lastActivity = Date.now(); };
        for (const event of ['pointerdown', 'keydown', 'wheel']) {
            document.addEventListener(event, () => {
                if (!this.idleWarning.open) reset();
            }, { passive: true });
        }
        document.getElementById('keepShopping').onclick = () => {
            reset();
            this.idleWarning.close();
        };
        this.idleWarning.oncancel = reset;
        setInterval(() => this.checkIdle(), 1000);
    }

    checkIdle() {
        if (this._checkoutActive || (!this.cart.length && !this.currentItemType)) return;
        const remaining = (this.settings?.idle_seconds ?? 120) -
            Math.floor((Date.now() - this.lastActivity) / 1000);
        if (remaining <= 0) {
            this.idleWarning.close();
            this.closeModal();
            this.cart = [];
            this.updateCartDisplay();
            this.showScreen('items');
            this.showToast('Session ended due to inactivity');
        } else if (remaining <= 15) {
            document.getElementById('idleCountdown').textContent = remaining;
            if (!this.idleWarning.open) this.idleWarning.showModal();
        }
    }

    async loadItemTypes() {
        try {
            const response = await fetch(`${this.apiBaseUrl}/item-types`);
            const data = await response.json();

            // Store settings and item types for later use
            this.settings = data.settings || {};
            this.itemTypes = data.item_types || [];

            this.itemTypesGrid.textContent = '';
            data.item_types.forEach(itemType => {
                const button = document.createElement('button');
                button.className = 'item-type-btn';
                // Item data comes from the API — build with textContent (XSS-safe)
                const icon = document.createElement('div');
                icon.className = 'item-icon';
                icon.textContent = itemType.icon;
                const name = document.createElement('div');
                name.className = 'item-name';
                name.textContent = itemType.name;
                button.appendChild(icon);
                button.appendChild(name);
                button.title = itemType.description;
                button.addEventListener('click', () => this.selectItemType(itemType));
                this.itemTypesGrid.appendChild(button);
            });

            this.log('Item types loaded');
        } catch (error) {
            this.log('Failed to load item types', 'error');
            console.error('Error loading item types:', error);
        }
    }

    async checkSystemHealth() {
        try {
            const response = await fetch(`${this.apiBaseUrl}/health`);
            const data = await response.json();

            if (data.status === 'healthy') {
                this.updateSystemStatus('System Online', true);
            } else {
                this.updateSystemStatus('System Issues', false);
            }
        } catch (error) {
            this.updateSystemStatus('System Offline', false);
            this.log('System health check failed', 'error');
        }
    }

    updateSystemStatus(text, online) {
        const statusIndicator = this.systemStatus.querySelector('.status-indicator');
        const statusText = this.systemStatus.querySelector('.status-text');

        statusText.textContent = text;
        statusIndicator.classList.toggle('offline', !online);
    }

    // ------------------------------------------------------------
    // Price entry modal (full-screen keypad on the kiosk)
    // ------------------------------------------------------------
    selectItemType(itemType, index = null) {
        if (!itemType || this._checkoutActive) return;
        this.hideToast();
        this.editIndex = index;
        this.currentItemType = itemType;
        this.entry = '';
        // Item data comes from the API — build with textContent (XSS-safe)
        this.modalItemType.textContent = '';
        const itemHeader = document.createElement('div');
        itemHeader.className = 'modal-item-header';
        const itemIcon = document.createElement('span');
        itemIcon.className = 'modal-item-icon';
        itemIcon.textContent = itemType.icon;
        const itemName = document.createElement('span');
        itemName.className = 'modal-item-name';
        itemName.textContent = itemType.name;
        itemHeader.appendChild(itemIcon);
        itemHeader.appendChild(itemName);
        const itemDescription = document.createElement('div');
        itemDescription.className = 'modal-item-description';
        itemDescription.textContent = itemType.description;
        this.modalItemType.appendChild(itemHeader);
        this.modalItemType.appendChild(itemDescription);
        const pricing = itemType.pricing;
        const fixed = pricing.mode === 'fixed';
        const manual = pricing.mode === 'manual';
        this.unit = pricing.mode === 'duration' ? 'min' : 'g';
        const rate = pricing.mode === 'duration' ? 'hour' : 'gram';
        document.getElementById('priceLabel').textContent = fixed ? 'Fixed price' :
            manual ? 'Enter price' : 'Enter ' + (this.unit === 'min' ? 'minutes' : 'grams') +
                ' · £' + (pricing.rate_pence / 100).toFixed(2) + ' per ' + rate;
        this.itemModal.querySelector('.keypad').hidden = fixed;
        this.itemModal.classList.toggle('fixed-price', fixed);
        this.itemModal.querySelector('[data-digit="."]').disabled = !manual;
        const presets = document.getElementById('presets');
        presets.replaceChildren();
        for (const value of pricing.presets || []) {
            const amount = manual ? value : this.pence(value);
            if (!amount || amount > Math.round((this.settings.max_price ?? 999.99) * 100)) continue;
            const button = document.createElement('button');
            button.textContent = manual ? '£' + (value / 100).toFixed(2) : value + ' ' + this.unit;
            button.onclick = () => {
                this.entry = manual ? (value / 100).toFixed(2) : String(value);
                this.replaceEntry = true;
                this.updatePriceDisplay();
            };
            presets.appendChild(button);
        }
        this.modalAdd.textContent = index === null ? 'Add to Cart' : 'Save changes';
        if (index !== null) {
            const item = this.cart[index];
            this.entry = String(item.units ?? item.price);
        }
        this.replaceEntry = true;
        this.updatePriceDisplay();
        this.showModal();
        this.log(`Selected item type: ${itemType.name}`);
    }

    showModal() {
        this.itemModal.classList.add('active');
        document.body.style.overflow = 'hidden';
    }

    closeModal() {
        this.itemModal.classList.remove('active');
        document.body.style.overflow = '';
        this.currentItemType = null;
        this.entry = '';
    }

    pence(value) {
        const pricing = this.currentItemType.pricing;
        switch (pricing.mode) {
            case 'fixed': return pricing.price_pence;
            case 'duration': return Math.round(value * pricing.rate_pence / 60);
            case 'weight': return value * pricing.rate_pence;
            case 'manual': return Math.round(value * 100);
        }
    }

    addDigit(digit) {
        const mode = this.currentItemType.pricing.mode;
        if (mode === 'fixed' || (digit === '.' && mode !== 'manual')) return;
        const input = this.replaceEntry ? '' : this.entry;
        const next = input === '' && digit === '.' ? '0.' : input + digit;
        const valid = mode === 'manual' ? /^\d{1,3}(\.\d{0,2})?$/ : /^\d{1,5}$/;
        if (!valid.test(next)) return;
        this.replaceEntry = false;
        this.entry = next;
        this.updatePriceDisplay();
    }

    clearPrice() {
        this.entry = '';
        this.updatePriceDisplay();
    }

    updatePriceDisplay() {
        const measured = ['duration', 'weight'].includes(this.currentItemType.pricing.mode);
        const value = Number(this.entry);
        this.priceDisplay.classList.toggle('measured', measured);
        const price = this.pence(value);
        const over = price > Math.round((this.settings.max_price ?? 999.99) * 100);
        this.priceDisplay.textContent = (measured ? value + ' ' + this.unit + ' = ' : '') +
            (over ? 'Over limit' : '£' + (price / 100).toFixed(2));
        this.modalAdd.disabled = !price || over;
    }

    addItemToCart() {
        if (!this.currentItemType || this._checkoutActive) return;
        const price = this.pence(Number(this.entry)) / 100;
        const max = this.settings.max_price ?? 999.99;
        if (!price || price > max) {
            this.showToast('Enter an amount from £0.01 to £' + max.toFixed(2), 'error');
            return;
        }
        if (this.editIndex === null && this.cart.length >= 50) {
            this.showToast('Maximum of 50 cart lines', 'error');
            return;
        }
        const index = this.editIndex ?? this.cart.length;
        const item = { item_type: this.currentItemType.name, price,
            quantity: this.cart[index]?.quantity ?? 1 };
        if (['duration', 'weight'].includes(this.currentItemType.pricing.mode)) {
            item.units = Number(this.entry);
        }
        this.cart[index] = item;
        this.updateCartDisplay();
        this.closeModal();
        this.showToast(this.editIndex === null ? 'Added ' + item.item_type : 'Changes saved', 'success');
    }

    removeItemFromCart(index) {
        const item = this.cart[index];
        this.cart.splice(index, 1);
        this.updateCartDisplay();

        this.log(`Removed ${item.item_type}: £${item.price.toFixed(2)}`);
        this.setStatus(`Removed ${item.item_type} from cart`);
    }

    clearCart() {
        if (this.cart.length === 0) {
            this.showToast('Cart is already empty');
            return;
        }

        this.cart = [];
        this.updateCartDisplay();
        this.log('Cart cleared');
        this.setStatus('Cart cleared');
    }

    itemCount() {
        return this.cart.reduce((n, item) => n + item.quantity, 0);
    }

    cartTotalPence() {
        return this.cart.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
    }

    updateCartDisplay() {
        const count = this.itemCount();
        const total = this.cartTotalPence() / 100;

        // Cart screen list (item names come from the API — textContent, XSS-safe)
        this.cartItems.textContent = '';
        if (count === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-cart-message';
            const message = document.createElement('p');
            message.textContent = 'Your cart is empty';
            const subtitle = document.createElement('p');
            subtitle.className = 'empty-cart-subtitle';
            subtitle.textContent = 'Add items to get started';
            empty.appendChild(message);
            empty.appendChild(subtitle);
            this.cartItems.appendChild(empty);
        } else {
            this.cart.forEach((item, index) => {
                const row = document.createElement('div');
                row.className = 'cart-item';

                const info = document.createElement('div');
                info.className = 'cart-item-info';
                const name = document.createElement('div');
                name.className = 'cart-item-name';
                name.textContent = item.item_type;
                const price = document.createElement('div');
                price.className = 'cart-item-price';
                price.textContent = `£${item.price.toFixed(2)}`;
                const type = this.itemTypes?.find(t => t.name === item.item_type);
                if (item.units) price.textContent = item.units +
                    (type?.pricing.mode === 'duration' ? ' min · ' : ' g · ') + price.textContent;
                if (item.quantity > 1) {
                    price.textContent += ' × ' + item.quantity + ' = £' +
                        (item.price * item.quantity).toFixed(2);
                }
                info.appendChild(name);
                info.appendChild(price);

                const removeBtn = document.createElement('button');
                removeBtn.className = 'remove-item-btn';
                removeBtn.setAttribute('aria-label', `Remove ${item.item_type}`);
                removeBtn.textContent = '×';
                removeBtn.addEventListener('click', () => this.removeItemFromCart(index));

                row.appendChild(info);
                const control = (text, label, action, disabled = false) => {
                    const button = document.createElement('button');
                    button.className = 'cart-control';
                    button.textContent = text;
                    button.setAttribute('aria-label', label + ' ' + item.item_type);
                    button.disabled = disabled;
                    button.onclick = action;
                    row.appendChild(button);
                };
                if (type && type.pricing.mode !== 'fixed') {
                    control('Edit', 'Edit', () => this.selectItemType(type, index));
                }
                const change = delta => {
                    item.quantity += delta;
                    this.updateCartDisplay();
                };
                control('−', 'Decrease', () => change(-1), item.quantity <= 1);
                const quantity = document.createElement('span');
                quantity.textContent = item.quantity;
                row.appendChild(quantity);
                control('+', 'Increase', () => change(1), item.quantity >= 100);
                row.appendChild(removeBtn);
                this.cartItems.appendChild(row);
            });
        }

        // Bottom bar summary (count white + total yellow; hint when empty)
        this.cartCount.textContent = this._itemCountText(count);
        this.cartTotal.textContent = `£${total.toFixed(2)}`;
        this.bottomBar.classList.toggle('is-empty', count === 0);

        // Button states
        this.clearCartBtn.disabled = count === 0;
        this.checkoutBtn.disabled = count === 0;

        // System status
        this.updateSystemStatus(count > 0 ? 'System Active' : 'System Ready', true);

        // Cart emptied while reviewing it → back to ITEMS
        if (count === 0 && this.currentScreen === 'cart') {
            this.showScreen('items');
        }
    }

    // ------------------------------------------------------------
    async processCheckout() {
        if (this._checkoutActive) {
            return; // never double-submit
        }

        if (this.cart.length === 0) {
            this.showToast('Please add items to your cart before checking out', 'error');
            return;
        }

        const total = this.cartTotalPence() / 100;
        const minTotal = this.settings?.min_price ?? 0.01;
        const maxTotal = this.settings?.max_price ?? 999.99;

        if (total < minTotal) {
            this.showToast(`Minimum total price must be £${minTotal.toFixed(2)}`, 'error');
            return;
        }

        if (total > maxTotal) {
            this.showToast(`Maximum total price is £${maxTotal.toFixed(2)}`, 'error');
            return;
        }

        // getRandomValues works on Pi kiosks served over a LAN HTTP connection.
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        const request = {
            attempt_id: Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''),
            items: this.cart,
            total_amount: total
        };
        try {
            localStorage.setItem('hackypay.payment', JSON.stringify(request));
        } catch {
            this.showToast('Cannot save checkout. Ask for assistance.', 'error');
            return;
        }
        await this._trackPayment(request, true);
    }

    async _trackPayment(request, submit) {
        this._checkoutActive = true;
        const run = ++this._checkoutRunId;
        this.paymentUrl = this.apiBaseUrl + '/checkout/' + request.attempt_id;
        this.showScreen('payment');
        this._setPaymentPhase('waiting');
        this.payCancelBtn.disabled = true;
        this.payTotal.textContent = '£' + request.total_amount.toFixed(2);
        this.payItemCount.textContent = this._itemCountText(this.itemCount());
        this._setPayStatus('Checking payment…');
        if (submit) {
            try {
                const response = await fetch(this.apiBaseUrl + '/checkout', {
                    method: 'POST', signal: AbortSignal.timeout(30000),
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(request)
                });
                const result = await response.json();
                if (response.status === 422 || response.status === 429 ||
                    (!result.attempt_id && [400, 409].includes(result.status_code))) {
                    this._finishCheckout(false, null, result.message || 'Checkout rejected');
                    return;
                }
            } catch {
                // The backend may already have submitted the payment. Only query it.
            }
        }

        const warning = 'Payment unverified. Do not pay again. Ask for assistance.';
        for (let count = 0; run === this._checkoutRunId && this._checkoutActive; count++) {
            try {
                const response = await fetch(this.paymentUrl + '/check', {
                    method: 'POST', signal: AbortSignal.timeout(15000)
                });
                if (!response.ok) throw new Error('Check failed');
                const result = await response.json();
                if (run !== this._checkoutRunId) return;
                if (result.state === 'SUCCESSFUL' && result.transaction_id) {
                    this._finishCheckout(true, result.transaction_id, 'Payment successful!');
                    return;
                }
                if (['FAILED', 'CANCELLED', 'REFUNDED', 'CHARGE_BACK'].includes(result.state)) {
                    this._finishCheckout(false, null, result.reason || result.state);
                    return;
                }
                this.payCancelBtn.disabled = result.state !== 'PENDING';
                if (count >= 40 || result.state === 'UNVERIFIED') {
                    this._setPayStatus(warning);
                } else if (result.state === 'CANCELLING') {
                    this._setPayStatus('Cancellation requested. Checking payment…');
                } else {
                    this._setPayStatus('Follow the prompts on the card reader');
                }
            } catch {
                this._setPayStatus(warning);
            }
            await this._sleep(count >= 40 ? 10000 : 2500);
        }
    }

    _finishCheckout(success, transactionId, message) {
        this.lastActivity = Date.now();
        localStorage.removeItem('hackypay.payment');
        this._checkoutActive = false;
        this.checkReader();
        this._resetCheckoutButton();

        if (success) {
            const total = this.cartTotalPence() / 100;
            this.log(`Completed — TX: ${transactionId || 'N/A'}`, 'success');
            this.setStatus(`Payment successful — £${total.toFixed(2)}`);

            // Existing semantics: cart cleared on success
            this.cart = [];
            this.updateCartDisplay();

            this._showDone(total);

            setTimeout(() => {
                this.setStatus('Select an item type to add to your cart');
            }, 6000);
            return;
        }

        const failureMessage = message === 'CANCELLED'
            ? 'Payment cancelled. Your cart is kept.'
            : (message || 'Payment unsuccessful') + ' Your cart is kept.';
        this.log(failureMessage, 'info');
        this.setStatus(failureMessage);
        this._setPaymentPhase('failed', failureMessage);
    }

    _resetCheckoutButton() {
        this.checkoutBtn.disabled = this.cart.length === 0;
    }

    // ------------------------------------------------------------
    // Payment screen phases + escape hatches
    // ------------------------------------------------------------
    _setPaymentPhase(phase, failureMessage) {
        const failed = phase === 'failed';
        this.payWaiting.classList.toggle('hidden', failed);
        this.payFailure.classList.toggle('visible', failed);
        this.payCancelBtn.classList.toggle('hidden', failed);
        if (failed) {
            this.payFailureMsg.textContent = failureMessage || '';
        }
    }

    _setPayStatus(text) {
        this.payStatus.textContent = text;
    }

    async cancelCheckout() {
        if (this.currentScreen !== 'payment') return;
        if (!this._checkoutActive) {
            this.showScreen('items');
            return;
        }
        if (this.payCancelBtn.disabled) return;
        this.payCancelBtn.disabled = true;
        this._setPayStatus('Requesting cancellation…');
        try {
            await fetch(this.paymentUrl + '/cancel', { method: 'POST', signal: AbortSignal.timeout(15000) });
        } catch {
            // Polling continues until we know the outcome.
        }
    }

    retryCheckout() {
        // Re-runs validation + a fresh checkout run from the failure phase
        this.processCheckout();
    }

    // Done screen — success moment, 5s countdown auto-return
    // ------------------------------------------------------------
    _showDone(amount) {
        this.hideToast();
        this.doneAmount.textContent = `£${amount.toFixed(2)}`;
        this.showScreen('done');
        this._startDoneCountdown();
    }

    _startDoneCountdown() {
        this._clearDoneTimer();
        let seconds = 5;
        this.doneCountdown.textContent = `Returning to items in ${seconds}...`;
        this._doneTimer = setInterval(() => {
            seconds -= 1;
            if (seconds <= 0) {
                this.finishDone();
                return;
            }
            this.doneCountdown.textContent = `Returning to items in ${seconds}...`;
        }, 1000);
    }

    finishDone() {
        this._clearDoneTimer();
        this.showScreen('items');
    }

    _clearDoneTimer() {
        if (this._doneTimer) {
            clearInterval(this._doneTimer);
            this._doneTimer = null;
        }
    }

    _sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // ------------------------------------------------------------
    // Status, log, toast
    // ------------------------------------------------------------
    setStatus(message) {
        this.statusMessage.textContent = message;
    }

    log(message, type = 'info') {
        const timestamp = new Date().toLocaleTimeString();
        const logEntry = document.createElement('div');
        logEntry.className = `log-entry ${type}`;
        logEntry.textContent = `[${timestamp}] ${message}`;

        this.logContent.appendChild(logEntry);
        this.logContent.scrollTop = this.logContent.scrollHeight;

        // Keep only last 50 log entries
        while (this.logContent.children.length > 50) {
            this.logContent.removeChild(this.logContent.firstChild);
        }
    }

    showToast(message, type = 'info') {
        this.toastText.textContent = message;
        this.toast.classList.remove('toast-success', 'toast-error');
        if (type === 'success') {
            this.toast.classList.add('toast-success');
        } else if (type === 'error') {
            this.toast.classList.add('toast-error');
        }

        // Restart the reveal transition if a toast is already showing
        this.toast.classList.remove('visible');
        void this.toast.offsetWidth;
        this.toast.classList.add('visible');

        clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => this.hideToast(), 3500);
    }

    hideToast() {
        clearTimeout(this._toastTimer);
        this.toast.classList.remove('visible');
    }

    // Brand font gate: warn visibly when Dunbar Low is not available and the
    // fallback stack is rendering instead (kiosk must never fail silently).
    verifyBrandFont() {
        if (!document.fonts || !document.fonts.ready) {
            this.showFontWarning();
            return;
        }

        document.fonts.ready.then(() => {
            let brandFontLoaded = false;
            try {
                brandFontLoaded = document.fonts.check('bold 1em "Dunbar Low"');
            } catch {
                brandFontLoaded = false;
            }
            if (!brandFontLoaded) {
                this.showFontWarning();
            }
        });
    }

    showFontWarning() {
        this.fontWarning.classList.add('visible');
        this.log('Brand font not found — using fallback display', 'error');
    }
}

// Initialize the application when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    window.app = new HackyPayApp();
});

// Handle page visibility changes
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && window.app) {
        // Check system health when page becomes visible
        window.app.checkSystemHealth();
    }
});

// Handle online/offline events
window.addEventListener('online', () => {
    if (window.app) {
        window.app.log('Connection restored', 'success');
        window.app.checkSystemHealth();
    }
});

window.addEventListener('offline', () => {
    if (window.app) {
        window.app.log('Connection lost', 'error');
        window.app.updateSystemStatus('System Offline', false);
    }
});
