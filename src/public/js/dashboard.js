const API_BASE = window.CONFIG.apiBase;
const WS_URL = window.CONFIG.wsUrl;
let ws;

// Connect WebSocket
function connectWebSocket() {
    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
        console.log('✅ WebSocket connected');
    };

    ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);

        if (msg.type === 'arbitrage_opportunity') {
            addOpportunity(msg.data);
        } else if (msg.type === 'trade_completed') {
            addTrade(msg.data);
            updateStats();
        } else if (msg.type === 'trade_error') {
            addTrade({...msg.data, status: 'failed'});
            updateStats();
        }
    };

    ws.onerror = (error) => {
        console.error('WebSocket error:', error);
    };

    ws.onclose = () => {
        console.log('WebSocket disconnected, reconnecting...');
        setTimeout(connectWebSocket, 5000);
    };
}

// Fetch and update stats
async function updateStats() {
    try {
        const response = await fetch(`${API_BASE}/api/trading/stats`);
        const data = await response.json();

        if (data.success) {
            const stats = data.data;

            // Status bar
            const statusEl = document.getElementById('status');
            statusEl.textContent = stats.isRunning && stats.config.enabled ? '🟢 Active' : '🔴 Inactive';
            statusEl.className = `status-value ${stats.isRunning && stats.config.enabled ? 'active' : 'inactive'}`;

            document.getElementById('dailyTrades').textContent = stats.risk.dailyTrades || 0;

            const dailyLoss = stats.risk.dailyLoss || 0;
            const pnlEl = document.getElementById('dailyPnL');
            pnlEl.textContent = `$${dailyLoss.toFixed(2)}`;
            pnlEl.className = `status-value ${dailyLoss >= 0 ? 'profit' : 'loss'}`;

            const activeCross = stats.risk.activeTrades?.crossExchange || 0;
            const activeTri = stats.risk.activeTrades?.triangular || 0;
            document.getElementById('activeTrades').textContent = activeCross + activeTri;

            // Statistics
            const trans = stats.transactions;
            document.getElementById('totalTrades').textContent = trans.total || 0;
            document.getElementById('completedTrades').textContent = trans.completed || 0;
            document.getElementById('failedTrades').textContent = trans.failed || 0;
            document.getElementById('totalProfit').textContent = `$${(trans.totalProfit || 0).toFixed(2)}`;
            document.getElementById('avgExecTime').textContent =
                trans.avgExecutionTime ? `${trans.avgExecutionTime.toFixed(0)}ms` : '—';

            const successRate = trans.total > 0
                ? ((trans.completed / trans.total) * 100).toFixed(1)
                : '—';
            document.getElementById('successRate').textContent =
                successRate !== '—' ? `${successRate}%` : '—';

            // Balances
            updateBalances(stats.balances);
        }
    } catch (error) {
        console.error('Error fetching stats:', error);
    }
}

function updateBalances(balances) {
    const balancesEl = document.getElementById('balances');

    if (!balances || balances.size === 0) {
        balancesEl.innerHTML = '<p style="opacity: 0.5;">No balance data</p>';
        return;
    }

    let html = '';

    balances?.forEach(item => {
        html += `<div class="balance-item">
                <div class="balance-exchange">${item.exchange.toUpperCase()}</div>
                <div class="balance-details">`;

        for (const balance of item.balances) {
            if (balance) {
                html += `<div>
                        <strong>${balance.currency}:</strong> ${balance.free.toFixed(balance.currency === 'USDT' ? 2 : 6)}
                    </div>`;
            }
        }

        html += `</div></div>`;
    })

    balancesEl.innerHTML = html;
    balancesEl.classList.remove('loading');
}

function addOpportunity(opp) {
    const container = document.getElementById('opportunities');
    container.classList.remove('loading');

    const div = document.createElement('div');
    div.className = 'opportunity';
    div.innerHTML = `
            <div class="opportunity-header">
                <span>${opp.symbol}</span>
                <span class="profit">+${opp.profitPercent.toFixed(2)}%</span>
            </div>
            <div class="opportunity-details">
                Buy: ${opp.buyExchange} @ $${opp.buyPrice.toFixed(2)} |
                Sell: ${opp.sellExchange} @ $${opp.sellPrice.toFixed(2)}<br>
                Confidence: ${opp.confidence.toFixed(0)}% |
                Size: $${(opp.recommendedTradeSize || 0).toFixed(2)}
            </div>
        `;

    container.prepend(div);

    // Keep only last 10
    while (container.children.length > 10) {
        container.removeChild(container.lastChild);
    }
}

function addTrade(trade) {
    const container = document.getElementById('trades');
    container.classList.remove('loading');

    const div = document.createElement('div');
    div.className = `trade ${trade.status}`;

    const profit = trade.profit?.netProfit || 0;
    const profitPercent = trade.profit?.profitPercent || 0;

    div.innerHTML = `
            <div class="trade-time">${new Date().toLocaleTimeString()}</div>
            <strong>${trade.opportunityType}</strong><br>
            Status: ${trade.status.toUpperCase()}<br>
            ${trade.status === 'completed' ? `
                Profit: <span class="${profit >= 0 ? 'profit' : 'loss'}">
                    $${profit.toFixed(2)} (${profitPercent.toFixed(2)}%)
                </span><br>
                Time: ${trade.executionTimeMs}ms
            ` : `
                Error: ${trade.error || 'Unknown'}
            `}
        `;

    container.prepend(div);

    // Keep only last 15
    while (container.children.length > 15) {
        container.removeChild(container.lastChild);
    }
}

async function enableTrading() {
    try {
        const response = await fetch(`${API_BASE}/api/trading/enable`, {
            method: 'POST'
        });
        const data = await response.json();
        alert(data.message);
        updateStats();
    } catch (error) {
        alert('Error enabling trading: ' + error.message);
    }
}

async function disableTrading() {
    try {
        const response = await fetch(`${API_BASE}/api/trading/disable`, {
            method: 'POST'
        });
        const data = await response.json();
        alert(data.message);
        updateStats();
    } catch (error) {
        alert('Error disabling trading: ' + error.message);
    }
}

// Fetch opportunities periodically
async function fetchOpportunities() {
    try {
        const response = await fetch(`${API_BASE}/api/opportunities?minProfit=0.5&limit=10`);
        const data = await response.json();

        if (data.success && data.data.opportunities.length > 0) {
            // Clear old opportunities
            const container = document.getElementById('opportunities');
            if (container.children.length === 0 ||
                container.querySelector('.loading')) {
                container.innerHTML = '';
            }

            data.data.opportunities.forEach(opp => {
                // Only add if not already present
                if (!document.querySelector(`[data-opp-id="${opp.id}"]`)) {
                    addOpportunity(opp);
                }
            });
        }
    } catch (error) {
        console.error('Error fetching opportunities:', error);
    }
}

// Initialize
connectWebSocket();
updateStats();
fetchOpportunities();

// Update every 5 seconds
setInterval(updateStats, 5000);
setInterval(fetchOpportunities, 10000);