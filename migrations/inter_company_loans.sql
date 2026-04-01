-- 利润中心拆借功能数据库设计
-- 基于现有 expense-tracker SQLite 数据库

-- 1. 利润中心表
CREATE TABLE IF NOT EXISTS profit_centers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,           -- 利润中心编码，如 PC001
    name TEXT NOT NULL,                   -- 名称，如"华东事业部"
    type TEXT DEFAULT 'department',       -- 类型：department/branch/subsidiary/service
    manager TEXT,                         -- 负责人
    credit_limit REAL DEFAULT 0,          -- 信用额度上限
    status TEXT DEFAULT 'active',         -- active/inactive
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- 2. 拆借记录表
CREATE TABLE IF NOT EXISTS inter_company_loans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_no TEXT UNIQUE NOT NULL,         -- 拆借单号，如 L20260401001
    
    -- 借贷双方
    lender_id INTEGER NOT NULL,           -- 出借方（贷款方）
    borrower_id INTEGER NOT NULL,         -- 借款方
    
    -- 金额与利率
    principal REAL NOT NULL,              -- 本金金额
    currency TEXT DEFAULT 'CNY',          -- 币种
    interest_rate REAL NOT NULL,          -- 年利率，如 0.06 表示 6%
    interest_type TEXT DEFAULT 'simple',  -- 计息方式：simple(单利)/compound(复利)
    interest_period TEXT DEFAULT 'year',  -- 计息周期：day/month/year
    
    -- 时间
    loan_date TEXT NOT NULL,              -- 借款日期
    due_date TEXT NOT NULL,               -- 到期日期
    actual_repay_date TEXT,               -- 实际还款日期
    
    -- 还款方式
    repayment_method TEXT DEFAULT 'bullet', -- bullet(到期一次性还本付息)/installment(分期还款)
    installment_count INTEGER DEFAULT 1,   -- 分期期数
    
    -- 状态
    status TEXT DEFAULT 'pending',        -- pending(待确认)/active(生效中)/repaying(还款中)/completed(已结清)/overdue(逾期)/cancelled(已取消)
    
    -- 备注
    purpose TEXT,                         -- 借款用途
    remarks TEXT,                         -- 备注
    
    -- 审批
    created_by TEXT,                      -- 创建人
    approved_by TEXT,                     -- 审批人
    approved_at TEXT,                     -- 审批时间
    
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    
    FOREIGN KEY (lender_id) REFERENCES profit_centers(id),
    FOREIGN KEY (borrower_id) REFERENCES profit_centers(id),
    CHECK (lender_id != borrower_id),     -- 不能自己借给自己
    CHECK (principal > 0),
    CHECK (interest_rate >= 0)
);

-- 3. 还款计划表（用于分期还款）
CREATE TABLE IF NOT EXISTS loan_repayment_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL,
    period_no INTEGER NOT NULL,           -- 期号，如第1期、第2期
    due_date TEXT NOT NULL,               -- 本期到期日
    principal_amount REAL NOT NULL,       -- 本期应还本金
    interest_amount REAL NOT NULL,        -- 本期应还利息
    total_amount REAL NOT NULL,           -- 本期应还总额
    
    -- 实际还款
    actual_repay_date TEXT,               -- 实际还款日期
    actual_amount REAL DEFAULT 0,         -- 实际还款金额
    
    status TEXT DEFAULT 'pending',        -- pending(待还)/paid(已还)/overdue(逾期)
    remarks TEXT,
    
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    
    FOREIGN KEY (loan_id) REFERENCES inter_company_loans(id),
    UNIQUE(loan_id, period_no)
);

-- 4. 还款记录表（实际还款流水）
CREATE TABLE IF NOT EXISTS loan_repayments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL,
    schedule_id INTEGER,                  -- 关联还款计划（如有）
    repay_date TEXT NOT NULL,             -- 还款日期
    amount REAL NOT NULL,                 -- 还款金额
    principal_amount REAL NOT NULL,       -- 其中本金
    interest_amount REAL NOT NULL,        -- 其中利息
    penalty_amount REAL DEFAULT 0,        -- 逾期罚息
    
    repay_method TEXT DEFAULT 'transfer', -- transfer(银行转账)/internal(内部划转)
    reference_no TEXT,                    -- 银行流水号
    remarks TEXT,
    created_by TEXT,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    
    FOREIGN KEY (loan_id) REFERENCES inter_company_loans(id),
    FOREIGN KEY (schedule_id) REFERENCES loan_repayment_schedules(id)
);

-- 5. 提醒设置表
CREATE TABLE IF NOT EXISTS loan_reminder_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reminder_days INTEGER DEFAULT 7,      -- 提前几天提醒
    reminder_email TEXT,                  -- 提醒邮箱
    enabled INTEGER DEFAULT 1,            -- 是否启用
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- 6. 插入默认提醒设置
INSERT OR IGNORE INTO loan_reminder_settings (id, reminder_days, enabled) VALUES (1, 7, 1);

-- 索引优化
CREATE INDEX IF NOT EXISTS idx_loans_lender ON inter_company_loans(lender_id);
CREATE INDEX IF NOT EXISTS idx_loans_borrower ON inter_company_loans(borrower_id);
CREATE INDEX IF NOT EXISTS idx_loans_status ON inter_company_loans(status);
CREATE INDEX IF NOT EXISTS idx_loans_due_date ON inter_company_loans(due_date);
CREATE INDEX IF NOT EXISTS idx_schedules_loan ON loan_repayment_schedules(loan_id);
CREATE INDEX IF NOT EXISTS idx_schedules_due ON loan_repayment_schedules(due_date);
CREATE INDEX IF NOT EXISTS idx_repayments_loan ON loan_repayments(loan_id);

-- 视图：利润中心余额汇总
CREATE VIEW IF NOT EXISTS profit_center_balances AS
SELECT 
    pc.id,
    pc.code,
    pc.name,
    pc.type,
    pc.status,
    -- 作为出借方的余额（应收）
    COALESCE(SUM(CASE WHEN l.status IN ('active', 'repaying', 'overdue') AND l.lender_id = pc.id THEN l.principal END), 0) AS total_lent,
    -- 作为借款方的余额（应付）
    COALESCE(SUM(CASE WHEN l.status IN ('active', 'repaying', 'overdue') AND l.borrower_id = pc.id THEN l.principal END), 0) AS total_borrowed,
    -- 净头寸
    COALESCE(SUM(CASE WHEN l.status IN ('active', 'repaying', 'overdue') AND l.lender_id = pc.id THEN l.principal END), 0) -
    COALESCE(SUM(CASE WHEN l.status IN ('active', 'repaying', 'overdue') AND l.borrower_id = pc.id THEN l.principal END), 0) AS net_position
FROM profit_centers pc
LEFT JOIN inter_company_loans l ON (l.lender_id = pc.id OR l.borrower_id = pc.id)
WHERE pc.status = 'active'
GROUP BY pc.id;

-- 视图：即将到期的拆借
CREATE VIEW IF NOT EXISTS upcoming_loans AS
SELECT 
    l.*,
    lender.name AS lender_name,
    borrower.name AS borrower_name,
    julianday(l.due_date) - julianday('now') AS days_remaining,
    -- 计算应还本息
    CASE 
        WHEN l.interest_period = 'day' THEN l.principal * (1 + l.interest_rate / 365 * (julianday(l.due_date) - julianday(l.loan_date)))
        WHEN l.interest_period = 'month' THEN l.principal * (1 + l.interest_rate / 12 * ((strftime('%Y', l.due_date) - strftime('%Y', l.loan_date)) * 12 + strftime('%m', l.due_date) - strftime('%m', l.loan_date)))
        ELSE l.principal * (1 + l.interest_rate * (julianday(l.due_date) - julianday(l.loan_date)) / 365)
    END AS total_due
FROM inter_company_loans l
JOIN profit_centers lender ON l.lender_id = lender.id
JOIN profit_centers borrower ON l.borrower_id = borrower.id
WHERE l.status IN ('active', 'repaying')
AND l.due_date >= date('now')
ORDER BY l.due_date;

-- 视图：逾期拆借
CREATE VIEW IF NOT EXISTS overdue_loans AS
SELECT 
    l.*,
    lender.name AS lender_name,
    borrower.name AS borrower_name,
    julianday('now') - julianday(l.due_date) AS overdue_days,
    -- 计算逾期本息
    CASE 
        WHEN l.interest_period = 'day' THEN l.principal * (1 + l.interest_rate / 365 * (julianday('now') - julianday(l.loan_date)))
        WHEN l.interest_period = 'month' THEN l.principal * (1 + l.interest_rate / 12 * ((strftime('%Y', 'now') - strftime('%Y', l.loan_date)) * 12 + strftime('%m', 'now') - strftime('%m', l.loan_date)))
        ELSE l.principal * (1 + l.interest_rate * (julianday('now') - julianday(l.loan_date)) / 365)
    END AS total_due
FROM inter_company_loans l
JOIN profit_centers lender ON l.lender_id = lender.id
JOIN profit_centers borrower ON l.borrower_id = borrower.id
WHERE l.status IN ('active', 'repaying')
AND l.due_date < date('now');
