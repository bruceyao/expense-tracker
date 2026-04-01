/**
 * 利润中心拆借管理 API 模块
 * 需要在 server.js 中引入: require('./routes/interCompanyLoans')(app, db);
 */

const express = require('express');

module.exports = function(app, db) {
    
    // ==================== 利润中心管理 ====================
    
    // 获取所有利润中心
    app.get('/api/profit-centers', (req, res) => {
        const { status = 'active' } = req.query;
        let sql = 'SELECT * FROM profit_centers';
        const params = [];
        
        if (status !== 'all') {
            sql += ' WHERE status = ?';
            params.push(status);
        }
        sql += ' ORDER BY code';
        
        db.all(sql, params, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: rows });
        });
    });
    
    // 获取利润中心详情（含余额）
    app.get('/api/profit-centers/:id', (req, res) => {
        const sql = `
            SELECT pc.*, pb.total_lent, pb.total_borrowed, pb.net_position
            FROM profit_centers pc
            LEFT JOIN profit_center_balances pb ON pc.id = pb.id
            WHERE pc.id = ?
        `;
        db.get(sql, [req.params.id], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!row) return res.status(404).json({ error: '利润中心不存在' });
            res.json({ data: row });
        });
    });
    
    // 创建利润中心
    app.post('/api/profit-centers', (req, res) => {
        const { code, name, type, manager, credit_limit } = req.body;
        
        if (!code || !name) {
            return res.status(400).json({ error: '编码和名称为必填项' });
        }
        
        const sql = `INSERT INTO profit_centers (code, name, type, manager, credit_limit) 
                     VALUES (?, ?, ?, ?, ?)`;
        
        db.run(sql, [code, name, type || 'department', manager, credit_limit || 0], function(err) {
            if (err) {
                if (err.message.includes('UNIQUE')) {
                    return res.status(400).json({ error: '编码已存在' });
                }
                return res.status(500).json({ error: err.message });
            }
            res.json({ success: true, id: this.lastID });
        });
    });
    
    // 更新利润中心
    app.put('/api/profit-centers/:id', (req, res) => {
        const { name, type, manager, credit_limit, status } = req.body;
        const sql = `UPDATE profit_centers 
                     SET name = ?, type = ?, manager = ?, credit_limit = ?, status = ?, 
                         updated_at = datetime('now', 'localtime')
                     WHERE id = ?`;
        
        db.run(sql, [name, type, manager, credit_limit, status, req.params.id], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            if (this.changes === 0) return res.status(404).json({ error: '利润中心不存在' });
            res.json({ success: true });
        });
    });
    
    // ==================== 拆借管理 ====================
    
    // 生成拆借单号
    function generateLoanNo() {
        const date = new Date();
        const dateStr = date.getFullYear().toString() + 
                       String(date.getMonth() + 1).padStart(2, '0') + 
                       String(date.getDate()).padStart(2, '0');
        const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        return `L${dateStr}${random}`;
    }
    
    // 计算利息
    function calculateInterest(principal, rate, startDate, endDate, period) {
        const days = Math.floor((new Date(endDate) - new Date(startDate)) / (1000 * 60 * 60 * 24));
        
        switch(period) {
            case 'day':
                return principal * (rate / 365) * days;
            case 'month':
                const months = Math.floor(days / 30); // 简化计算
                return principal * (rate / 12) * months;
            case 'year':
            default:
                return principal * rate * (days / 365);
        }
    }
    
    // 获取拆借列表
    app.get('/api/loans', (req, res) => {
        const { status, lender_id, borrower_id, page = 1, limit = 20 } = req.query;
        let sql = `
            SELECT l.*, 
                   lender.name AS lender_name, 
                   borrower.name AS borrower_name
            FROM inter_company_loans l
            JOIN profit_centers lender ON l.lender_id = lender.id
            JOIN profit_centers borrower ON l.borrower_id = borrower.id
            WHERE 1=1
        `;
        const params = [];
        
        if (status) {
            sql += ' AND l.status = ?';
            params.push(status);
        }
        if (lender_id) {
            sql += ' AND l.lender_id = ?';
            params.push(lender_id);
        }
        if (borrower_id) {
            sql += ' AND l.borrower_id = ?';
            params.push(borrower_id);
        }
        
        sql += ' ORDER BY l.created_at DESC';
        
        // 分页
        const offset = (page - 1) * limit;
        sql += ` LIMIT ? OFFSET ?`;
        params.push(parseInt(limit), parseInt(offset));
        
        db.all(sql, params, (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: rows, page: parseInt(page), limit: parseInt(limit) });
        });
    });
    
    // 获取拆借详情
    app.get('/api/loans/:id', (req, res) => {
        const sql = `
            SELECT l.*, 
                   lender.name AS lender_name, 
                   borrower.name AS borrower_name
            FROM inter_company_loans l
            JOIN profit_centers lender ON l.lender_id = lender.id
            JOIN profit_centers borrower ON l.borrower_id = borrower.id
            WHERE l.id = ?
        `;
        
        db.get(sql, [req.params.id], (err, loan) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!loan) return res.status(404).json({ error: '拆借记录不存在' });
            
            // 获取还款计划
            db.all('SELECT * FROM loan_repayment_schedules WHERE loan_id = ? ORDER BY period_no', 
                [req.params.id], (err, schedules) => {
                if (err) return res.status(500).json({ error: err.message });
                
                // 获取还款记录
                db.all('SELECT * FROM loan_repayments WHERE loan_id = ? ORDER BY repay_date DESC', 
                    [req.params.id], (err, repayments) => {
                    if (err) return res.status(500).json({ error: err.message });
                    
                    // 计算当前应还本息
                    const interest = calculateInterest(
                        loan.principal, 
                        loan.interest_rate, 
                        loan.loan_date, 
                        new Date().toISOString().split('T')[0],
                        loan.interest_period
                    );
                    
                    res.json({
                        data: {
                            ...loan,
                            current_interest: Math.round(interest * 100) / 100,
                            total_due: Math.round((loan.principal + interest) * 100) / 100,
                            schedules,
                            repayments
                        }
                    });
                });
            });
        });
    });
    
    // 创建拆借申请
    app.post('/api/loans', (req, res) => {
        const {
            lender_id, borrower_id, principal, interest_rate,
            interest_type, interest_period, loan_date, due_date,
            repayment_method, installment_count, purpose, remarks, created_by
        } = req.body;
        
        // 验证
        if (!lender_id || !borrower_id || !principal || !interest_rate || !loan_date || !due_date) {
            return res.status(400).json({ error: '缺少必填字段' });
        }
        
        if (lender_id === borrower_id) {
            return res.status(400).json({ error: '借款方和贷款方不能相同' });
        }
        
        const loanNo = generateLoanNo();
        const sql = `INSERT INTO inter_company_loans 
            (loan_no, lender_id, borrower_id, principal, interest_rate, interest_type, interest_period,
             loan_date, due_date, repayment_method, installment_count, purpose, remarks, created_by, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`;
        
        db.run(sql, [
            loanNo, lender_id, borrower_id, principal, interest_rate,
            interest_type || 'simple', interest_period || 'year',
            loan_date, due_date, repayment_method || 'bullet', 
            installment_count || 1, purpose, remarks, created_by
        ], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            
            const loanId = this.lastID;
            
            // 如果是分期还款，生成还款计划
            if (repayment_method === 'installment' && installment_count > 1) {
                generateRepaymentSchedule(loanId, principal, interest_rate, 
                    loan_date, due_date, installment_count, interest_period);
            }
            
            res.json({ success: true, id: loanId, loan_no: loanNo });
        });
    });
    
    // 生成还款计划
    function generateRepaymentSchedule(loanId, principal, rate, startDate, endDate, count, period) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        const totalDays = Math.floor((end - start) / (1000 * 60 * 60 * 24));
        const periodDays = Math.floor(totalDays / count);
        
        const principalPerPeriod = Math.round(principal / count * 100) / 100;
        
        for (let i = 1; i <= count; i++) {
            const periodEnd = new Date(start);
            periodEnd.setDate(periodEnd.getDate() + periodDays * i);
            
            // 最后一期还清所有剩余本金
            const periodPrincipal = i === count 
                ? principal - principalPerPeriod * (count - 1)
                : principalPerPeriod;
            
            // 简化利息计算（实际应该按实际天数计算）
            const periodInterest = Math.round(principal * (rate / 365) * periodDays * 100) / 100;
            
            db.run(`INSERT INTO loan_repayment_schedules 
                (loan_id, period_no, due_date, principal_amount, interest_amount, total_amount)
                VALUES (?, ?, ?, ?, ?, ?)`,
                [loanId, i, periodEnd.toISOString().split('T')[0], 
                 periodPrincipal, periodInterest, periodPrincipal + periodInterest]
            );
        }
    }
    
    // 确认拆借（审批通过）
    app.post('/api/loans/:id/approve', (req, res) => {
        const { approved_by } = req.body;
        const sql = `UPDATE inter_company_loans 
                     SET status = 'active', approved_by = ?, approved_at = datetime('now', 'localtime')
                     WHERE id = ? AND status = 'pending'`;
        
        db.run(sql, [approved_by, req.params.id], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            if (this.changes === 0) return res.status(400).json({ error: '拆借不存在或已处理' });
            res.json({ success: true });
        });
    });
    
    // 拒绝拆借
    app.post('/api/loans/:id/reject', (req, res) => {
        const { remarks } = req.body;
        const sql = `UPDATE inter_company_loans 
                     SET status = 'cancelled', remarks = COALESCE(remarks, '') || ' [拒绝原因: ' || ? || ']'
                     WHERE id = ? AND status = 'pending'`;
        
        db.run(sql, [remarks, req.params.id], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            if (this.changes === 0) return res.status(400).json({ error: '拆借不存在或已处理' });
            res.json({ success: true });
        });
    });
    
    // 还款
    app.post('/api/loans/:id/repay', (req, res) => {
        const { repay_date, amount, principal_amount, interest_amount, repay_method, reference_no, remarks, created_by } = req.body;
        
        if (!repay_date || !amount) {
            return res.status(400).json({ error: '还款日期和金额为必填项' });
        }
        
        db.get('SELECT * FROM inter_company_loans WHERE id = ?', [req.params.id], (err, loan) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!loan) return res.status(404).json({ error: '拆借不存在' });
            
            // 计算应还本息
            const interest = calculateInterest(
                loan.principal, 
                loan.interest_rate, 
                loan.loan_date, 
                repay_date,
                loan.interest_period
            );
            
            const totalDue = loan.principal + interest;
            
            // 记录还款
            const sql = `INSERT INTO loan_repayments 
                (loan_id, repay_date, amount, principal_amount, interest_amount, 
                 repay_method, reference_no, remarks, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
            
            db.run(sql, [
                req.params.id, repay_date, amount, 
                principal_amount || amount, interest_amount || 0,
                repay_method || 'transfer', reference_no, remarks, created_by
            ], function(err) {
                if (err) return res.status(500).json({ error: err.message });
                
                // 如果全部还清，更新状态
                const totalRepaid = getTotalRepaid(req.params.id, (err, total) => {
                    if (err) return;
                    if (total >= totalDue) {
                        db.run(`UPDATE inter_company_loans 
                                SET status = 'completed', actual_repay_date = ?
                                WHERE id = ?`,
                                [repay_date, req.params.id]);
                    } else {
                        db.run(`UPDATE inter_company_loans SET status = 'repaying' WHERE id = ?`, [req.params.id]);
                    }
                });
                
                res.json({ success: true, id: this.lastID });
            });
        });
    });
    
    // 获取累计已还金额
    function getTotalRepaid(loanId, callback) {
        db.get('SELECT COALESCE(SUM(amount), 0) as total FROM loan_repayments WHERE loan_id = ?', 
            [loanId], (err, row) => {
            callback(err, row ? row.total : 0);
        });
    }
    
    // ==================== 报表与提醒 ====================
    
    // 获取利润中心余额汇总
    app.get('/api/reports/profit-center-balances', (req, res) => {
        db.all('SELECT * FROM profit_center_balances', [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: rows });
        });
    });
    
    // 获取即将到期的拆借
    app.get('/api/reports/upcoming-loans', (req, res) => {
        const { days = 7 } = req.query;
        const sql = `SELECT * FROM upcoming_loans WHERE days_remaining <= ? ORDER BY due_date`;
        db.all(sql, [parseInt(days)], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: rows });
        });
    });
    
    // 获取逾期拆借
    app.get('/api/reports/overdue-loans', (req, res) => {
        db.all('SELECT * FROM overdue_loans ORDER BY overdue_days DESC', [], (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: rows });
        });
    });
    
    // 获取拆借统计
    app.get('/api/reports/loan-statistics', (req, res) => {
        const sql = `
            SELECT 
                COUNT(*) as total_loans,
                SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active_count,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_count,
                SUM(CASE WHEN status = 'overdue' OR (status = 'active' AND due_date < date('now')) THEN 1 ELSE 0 END) as overdue_count,
                SUM(CASE WHEN status IN ('active', 'repaying') THEN principal ELSE 0 END) as outstanding_principal
            FROM inter_company_loans
        `;
        db.get(sql, [], (err, stats) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: stats });
        });
    });
    
    // 获取提醒设置
    app.get('/api/reminder-settings', (req, res) => {
        db.get('SELECT * FROM loan_reminder_settings WHERE id = 1', [], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ data: row || { reminder_days: 7, enabled: 1 } });
        });
    });
    
    // 更新提醒设置
    app.put('/api/reminder-settings', (req, res) => {
        const { reminder_days, reminder_email, enabled } = req.body;
        const sql = `UPDATE loan_reminder_settings 
                     SET reminder_days = ?, reminder_email = ?, enabled = ?, updated_at = datetime('now', 'localtime')
                     WHERE id = 1`;
        
        db.run(sql, [reminder_days, reminder_email, enabled ? 1 : 0], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            if (this.changes === 0) {
                // 插入默认记录
                db.run(`INSERT INTO loan_reminder_settings (id, reminder_days, reminder_email, enabled) 
                        VALUES (1, ?, ?, ?)`, [reminder_days, reminder_email, enabled ? 1 : 0]);
            }
            res.json({ success: true });
        });
    });
    
    console.log('[InterCompanyLoans] API 路由已注册');
};
