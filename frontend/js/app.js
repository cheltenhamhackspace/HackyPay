class HackyPayApp {
    constructor() {
        this.apiBaseUrl = '/api';
        this.cart = [];
        this.currentItemType = null;
        this.currentPrice = '0.00';

        // Screen state machine: 'items' | 'cart' | 'payment' | 'done'
        this.currentScreen = 'items';

        this._checkoutActive = false;
        this._checkoutRunId = 0;
        this._doneTimer = null;

        this.initializeElements();
        this.bindEvents();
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
    selectItemType(itemType) {
        this.currentItemType = itemType;
        this.currentPrice = '0.00';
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
        this.priceDisplay.textContent = '£0.00';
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
        this.currentPrice = '0.00';
    }

    addDigit(digit) {
        if (digit === '.') {
            if (!this.currentPrice.includes('.')) {
                if (this.currentPrice === '0.00') {
                    this.currentPrice = '0.';
                } else {
                    this.currentPrice += '.';
                }
            }
        } else {
            if (this.currentPrice === '0.00') {
                this.currentPrice = digit;
            } else if (this.currentPrice.includes('.')) {
                const parts = this.currentPrice.split('.');
                if (parts[1].length < 2) {
                    this.currentPrice += digit;
                }
            } else {
                if (this.currentPrice.length < 6) {
                    this.currentPrice += digit;
                }
            }
        }

        this.updatePriceDisplay();
    }

    clearPrice() {
        this.currentPrice = '0.00';
        this.updatePriceDisplay();
    }

    updatePriceDisplay() {
        let displayPrice = this.currentPrice;

        // Format the price for display
        if (displayPrice.includes('.')) {
            const parts = displayPrice.split('.');
            if (parts[1].length === 0) {
                displayPrice = parts[0] + '.';
            } else if (parts[1].length === 1) {
                displayPrice = parts[0] + '.' + parts[1];
            } else {
                displayPrice = parts[0] + '.' + parts[1].substring(0, 2);
            }
        } else {
            displayPrice = displayPrice;
        }

        this.priceDisplay.textContent = `£${displayPrice}`;
    }

    // ------------------------------------------------------------
    // Cart
    // ------------------------------------------------------------
    async addItemToCart() {
        const price = parseFloat(this.currentPrice);
        const maxPrice = this.settings?.max_price || 49.99;

        if (isNaN(price) || price <= 0) {
            this.showToast('Please enter a valid price greater than £0.00', 'error');
            return;
        }

        if (price > maxPrice) {
            this.showToast(`Maximum price is £${maxPrice.toFixed(2)}`, 'error');
            return;
        }

        const item = {
            item_type: this.currentItemType.name,
            price: price,
            quantity: 1
        };

        this.cart.push(item);
        this.updateCartDisplay();
        this.closeModal();

        this.log(`Added ${item.item_type}: £${price.toFixed(2)}`, 'success');
        this.setStatus(`Added ${item.item_type} (£${price.toFixed(2)}) to cart`);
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

    updateCartDisplay() {
        const count = this.cart.length;
        const total = this.cart.reduce((sum, item) => sum + (item.price * item.quantity), 0);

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
                info.appendChild(name);
                info.appendChild(price);

                const removeBtn = document.createElement('button');
                removeBtn.className = 'remove-item-btn';
                removeBtn.setAttribute('aria-label', `Remove ${item.item_type}`);
                removeBtn.textContent = '×';
                removeBtn.addEventListener('click', () => this.removeItemFromCart(index));

                row.appendChild(info);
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

        const total = this.cart.reduce((sum, item) =>
            sum + Math.round(item.price * 100) * item.quantity, 0) / 100;
        const minTotal = this.settings?.min_price || 1.00;
        const maxTotal = this.settings?.max_price || 49.99;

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
        this.payItemCount.textContent = this._itemCountText(this.cart.length);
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
        localStorage.removeItem('hackypay.payment');
        this._checkoutActive = false;
        this._resetCheckoutButton();

        if (success) {
            const total = this.cart.reduce((sum, item) => sum + (item.price * item.quantity), 0);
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
