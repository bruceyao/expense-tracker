const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const compression = require('compression');

const app = express();
const PORT = 3000;

// 简单的 session 存储（内存中）
const sessions = new Map();
const SESSION_TIMEOUT = 24 * 60 * 60 * 1000; // 24小时

// 清理过期 session
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessions.entries()) {
    if (now - session.createdAt > SESSION_TIMEOUT) {
      sessions.delete(token);
    }
  }
}, 60 * 60 * 1000); // 每小时清理一次

// 生成随机 token
function generateToken() {
  return Math.random().toString(36).substring(2) + Date.now().toString(36);
}

// 验证登录中间件
function authMiddleware(req, res, next) {
  // 登录接口和静态资源不需要验证
  const publicPaths = ['/api/login', '/api/logout', '/login.html', '/'];
  if (publicPaths.includes(req.path) || req.path.startsWith('/static/')) {
    return next();
  }
  
  const token = req.headers.authorization?.replace('Bearer ', '') || req.query.token;
  if (!token || !sessions.has(token)) {
    return res.status(401).json({ error: '未登录或登录已过期' });
  }
  
  const session = sessions.get(token);
  if (Date.now() - session.createdAt > SESSION_TIMEOUT) {
    sessions.delete(token);
    return res.status(401).json({ error: '登录已过期' });
  }
  
  req.user = session.user;
  next();
}

// 开启Gzip压缩（必须在静态文件中间件之前）
app.use(compression({
  level: 6,
  filter: (req, res) => {
    if (req.headers['x-no-compression']) {
      return false;
    }
    return compression.filter(req, res);
  }
}));

app.use(express.json());
app.use(authMiddleware);
app.use(express.static('public'));

// 初始化数据库
const db = new sqlite3.Database('./expenses.db');

db.serialize(() => {
  // 人员表
  db.run(`CREATE TABLE IF NOT EXISTS persons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    phone TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // 费用类型表
  db.run(`CREATE TABLE IF NOT EXISTS expense_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT
  )`);

  // 费用记录表
  db.run(`CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id INTEGER NOT NULL,
    type_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    due_date DATE NOT NULL,
    description TEXT,
    status TEXT DEFAULT 'pending',
    paid_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (person_id) REFERENCES persons(id),
    FOREIGN KEY (type_id) REFERENCES expense_types(id)
  )`);

  // 初始化默认费用类型
  const defaultTypes = ['办公用品', '差旅费', '餐饮费', '维修费', '通讯费', '其他'];
  defaultTypes.forEach(type => {
    db.run(`INSERT OR IGNORE INTO expense_types (name) VALUES (?)`, [type]);
  });

  // 收入记录表
  db.run(`CREATE TABLE IF NOT EXISTS incomes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    amount REAL NOT NULL,
    date DATE NOT NULL,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // 支付记录表（支持分批支付）
  db.run(`CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expense_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    note TEXT,
    paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expense_id) REFERENCES expenses(id) ON DELETE CASCADE
  )`);

  // 用户表
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    name TEXT,
    role TEXT DEFAULT 'admin',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`, (err) => {
    if (err) return console.error('创建用户表失败:', err);
    // 创建默认管理员账号（admin / admin123）
    db.run(
      `INSERT OR IGNORE INTO users (username, password, name, role) VALUES (?, ?, ?, ?)`,
      ['admin', 'admin123', '管理员', 'admin'],
      (err) => {
        if (err) console.error('创建默认用户失败:', err);
        else console.log('管理员账号: admin / boke980801');
      }
    );
  });
});

// ===== API 路由 =====

// 登录
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  
  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空' });
  }
  
  db.get(
    `SELECT * FROM users WHERE username = ? AND password = ?`,
    [username, password],
    (err, user) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!user) return res.status(401).json({ error: '用户名或密码错误' });
      
      const token = generateToken();
      sessions.set(token, {
        user: { id: user.id, username: user.username, name: user.name, role: user.role },
        createdAt: Date.now()
      });
      
      res.json({
        token,
        user: { id: user.id, username: user.username, name: user.name, role: user.role }
      });
    }
  );
});

// 登出
app.post('/api/logout', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) sessions.delete(token);
  res.json({ success: true });
});

// 检查登录状态
app.get('/api/me', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token || !sessions.has(token)) {
    return res.status(401).json({ error: '未登录' });
  }
  const session = sessions.get(token);
  res.json({ user: session.user });
});

// 修改密码
app.put('/api/user/password', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token || !sessions.has(token)) {
    return res.status(401).json({ error: '未登录' });
  }
  
  const { oldPassword, newPassword } = req.body;
  
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: '原密码和新密码不能为空' });
  }
  
  if (newPassword.length < 6) {
    return res.status(400).json({ error: '新密码长度至少6位' });
  }
  
  const session = sessions.get(token);
  const userId = session.user.id;
  
  // 验证原密码
  db.get(
    `SELECT * FROM users WHERE id = ? AND password = ?`,
    [userId, oldPassword],
    (err, user) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!user) return res.status(401).json({ error: '原密码错误' });
      
      // 更新密码
      db.run(
        `UPDATE users SET password = ? WHERE id = ?`,
        [newPassword, userId],
        function(err) {
          if (err) return res.status(500).json({ error: err.message });
          res.json({ success: true, message: '密码修改成功' });
        }
      );
    }
  );
});

// 获取所有人员
app.get('/api/persons', (req, res) => {
  db.all(`SELECT * FROM persons ORDER BY name`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 添加人员
app.post('/api/persons', (req, res) => {
  const { name, phone } = req.body;
  db.run(`INSERT INTO persons (name, phone) VALUES (?, ?)`, [name, phone], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, name, phone });
  });
});

// 删除人员
app.delete('/api/persons/:id', (req, res) => {
  const { id } = req.params;
  db.run(`DELETE FROM persons WHERE id = ?`, [id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ deleted: this.changes });
  });
});

// 更新人员
app.put('/api/persons/:id', (req, res) => {
  const { id } = req.params;
  const { name, phone } = req.body;
  db.run(`UPDATE persons SET name = ?, phone = ? WHERE id = ?`, [name, phone, id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ updated: this.changes });
  });
});

// 获取所有费用类型
app.get('/api/expense-types', (req, res) => {
  db.all(`SELECT * FROM expense_types ORDER BY name`, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 添加费用类型
app.post('/api/expense-types', (req, res) => {
  const { name, description } = req.body;
  db.run(`INSERT INTO expense_types (name, description) VALUES (?, ?)`, [name, description], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ id: this.lastID, name, description });
  });
});

// 更新费用类型
app.put('/api/expense-types/:id', (req, res) => {
  const { id } = req.params;
  const { name, description } = req.body;
  db.run(`UPDATE expense_types SET name = ?, description = ? WHERE id = ?`, [name, description, id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ updated: this.changes });
  });
});

// 删除费用类型
app.delete('/api/expense-types/:id', (req, res) => {
  const { id } = req.params;
  db.run(`DELETE FROM expense_types WHERE id = ?`, [id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ deleted: this.changes });
  });
});

// 获取费用记录（带筛选）
app.get('/api/expenses', (req, res) => {
  const { person_id, type_id, status, start_date, end_date } = req.query;
  
  // 先获取所有费用记录（带支付金额计算）
  let sql = `
    SELECT 
      e.*, 
      p.name as person_name, 
      t.name as type_name,
      COALESCE(py.total_paid, 0) as paid_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as total_paid 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE 1=1
  `;
  const params = [];

  if (person_id) { sql += ` AND e.person_id = ?`; params.push(person_id); }
  if (type_id) { sql += ` AND e.type_id = ?`; params.push(type_id); }
  if (start_date) { sql += ` AND e.due_date >= ?`; params.push(start_date); }
  if (end_date) { sql += ` AND e.due_date <= ?`; params.push(end_date); }
  
  sql += ` ORDER BY e.due_date DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    
    // 处理每条记录的已支付金额（兼容原有数据）
    const processed = rows.map(row => {
      let paidAmount = parseFloat(row.paid_amount || 0);
      // 如果状态是paid但没有支付记录，说明是旧数据，已付金额=总金额
      if (row.status === 'paid' && paidAmount === 0) {
        paidAmount = parseFloat(row.amount);
      }
      return {
        ...row,
        paid_amount: paidAmount
      };
    });
    
    // 根据状态筛选
    let result = processed;
    if (status === 'pending') {
      // 未支付：一分钱都没付的
      result = processed.filter(row => row.paid_amount === 0);
    } else if (status === 'partial') {
      // 部分支付：付了一部分但没付完的
      result = processed.filter(row => row.paid_amount > 0 && row.paid_amount < parseFloat(row.amount));
    } else if (status === 'paid') {
      // 已支付：只要付过钱的都算（包括完全支付和部分支付）
      result = processed.filter(row => row.paid_amount > 0);
    }
    
    // 计算最终状态
    result = result.map(row => ({
      ...row,
      status: parseFloat(row.paid_amount) >= parseFloat(row.amount) ? 'paid' : 
              (parseFloat(row.paid_amount) > 0 ? 'partial' : 'pending')
    }));
    
    res.json(result);
  });
});

// 添加费用记录
app.post('/api/expenses', (req, res) => {
  const { person_id, type_id, amount, due_date, description } = req.body;
  db.run(
    `INSERT INTO expenses (person_id, type_id, amount, due_date, description) VALUES (?, ?, ?, ?, ?)`,
    [person_id, type_id, amount, due_date, description],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: this.lastID });
    }
  );
});

// 添加支付记录（支持分批支付）
app.post('/api/expenses/:id/payments', (req, res) => {
  const { id } = req.params;
  const { amount, note } = req.body;
  
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: '支付金额必须大于0' });
  }

  // 先查询费用总金额和已支付金额
  db.get(`
    SELECT e.amount, COALESCE(SUM(p.amount), 0) as paid_amount 
    FROM expenses e 
    LEFT JOIN payments p ON e.id = p.expense_id 
    WHERE e.id = ?
    GROUP BY e.id
  `, [id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: '费用记录不存在' });
    
    const totalAmount = parseFloat(row.amount);
    const currentPaid = parseFloat(row.paid_amount);
    const newPaid = currentPaid + parseFloat(amount);
    
    // 检查是否超额支付
    if (newPaid > totalAmount) {
      return res.status(400).json({ 
        error: `支付金额超出剩余应付金额。剩余应付: ¥${(totalAmount - currentPaid).toFixed(2)}` 
      });
    }

    // 插入支付记录
    db.run(
      `INSERT INTO payments (expense_id, amount, note) VALUES (?, ?, ?)`,
      [id, amount, note || ''],
      function(err) {
        if (err) return res.status(500).json({ error: err.message });
        
        // 更新费用状态
        const newStatus = newPaid >= totalAmount ? 'paid' : 'pending';
        db.run(
          `UPDATE expenses SET status = ?, paid_at = CASE WHEN ? >= ? THEN datetime('now') ELSE paid_at END WHERE id = ?`,
          [newStatus, newPaid, totalAmount, id],
          function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ 
              payment_id: this.lastID, 
              paid_amount: newPaid,
              total_amount: totalAmount,
              status: newStatus,
              is_fully_paid: newPaid >= totalAmount
            });
          }
        );
      }
    );
  });
});

// 获取费用的支付记录
app.get('/api/expenses/:id/payments', (req, res) => {
  const { id } = req.params;
  db.all(
    `SELECT * FROM payments WHERE expense_id = ? ORDER BY paid_at DESC`,
    [id],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    }
  );
});

// 删除支付记录
app.delete('/api/payments/:id', (req, res) => {
  const { id } = req.params;
  
  // 先获取支付记录对应的费用ID
  db.get(`SELECT expense_id, amount FROM payments WHERE id = ?`, [id], (err, payment) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!payment) return res.status(404).json({ error: '支付记录不存在' });
    
    // 删除支付记录
    db.run(`DELETE FROM payments WHERE id = ?`, [id], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      
      // 更新费用状态
      const expenseId = payment.expense_id;
      db.get(`SELECT COALESCE(SUM(amount), 0) as paid_amount FROM payments WHERE expense_id = ?`, [expenseId], (err, result) => {
        if (err) return res.status(500).json({ error: err.message });
        
        const newStatus = parseFloat(result.paid_amount) > 0 ? 'pending' : 'pending';
        db.run(
          `UPDATE expenses SET status = ?, paid_at = NULL WHERE id = ?`,
          [newStatus, expenseId],
          function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ deleted: true, expense_id: expenseId });
          }
        );
      });
    });
  });
});

// 标记已支付（旧API，兼容一次性支付，自动付清剩余金额）
app.put('/api/expenses/:id/pay', (req, res) => {
  const { id } = req.params;
  
  // 查询费用总金额和已支付金额
  db.get(`
    SELECT e.amount, COALESCE(SUM(p.amount), 0) as paid_amount 
    FROM expenses e 
    LEFT JOIN payments p ON e.id = p.expense_id 
    WHERE e.id = ?
    GROUP BY e.id
  `, [id], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: '费用记录不存在' });
    
    const totalAmount = parseFloat(row.amount);
    const currentPaid = parseFloat(row.paid_amount);
    const remaining = totalAmount - currentPaid;
    
    if (remaining <= 0) {
      return res.json({ message: '该费用已全额支付' });
    }

    // 自动支付剩余金额
    db.run(
      `INSERT INTO payments (expense_id, amount, note) VALUES (?, ?, ?)`,
      [id, remaining, '一次性支付剩余金额'],
      function(err) {
        if (err) return res.status(500).json({ error: err.message });
        
        db.run(
          `UPDATE expenses SET status = 'paid', paid_at = datetime('now') WHERE id = ?`,
          [id],
          function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ updated: this.changes, paid_amount: totalAmount });
          }
        );
      }
    );
  });
});

// 删除费用记录
app.delete('/api/expenses/:id', (req, res) => {
  const { id } = req.params;
  db.run(`DELETE FROM expenses WHERE id = ?`, [id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ deleted: this.changes });
  });
});

// 更新费用记录
app.put('/api/expenses/:id', (req, res) => {
  const { id } = req.params;
  const { person_id, type_id, amount, due_date, description, status } = req.body;
  db.run(
    `UPDATE expenses SET person_id = ?, type_id = ?, amount = ?, due_date = ?, description = ?, status = ? WHERE id = ?`,
    [person_id, type_id, amount, due_date, description || '', status, id],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ updated: this.changes });
    }
  );
});

// 统计汇总
app.get('/api/statistics', (req, res) => {
  const { start_date, end_date } = req.query;
  
  // 总体统计（使用支付记录计算实际已支付金额，兼容原有已支付数据）
  let totalSql = `
    SELECT 
      COUNT(*) as total_count,
      SUM(e.amount) as total_amount,
      SUM(
        CASE 
          WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(p.paid_amount, 0)
        END
      ) as paid_amount,
      SUM(
        e.amount - CASE 
          WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(p.paid_amount, 0)
        END
      ) as pending_amount
    FROM expenses e
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as paid_amount 
      FROM payments 
      GROUP BY expense_id
    ) p ON e.id = p.expense_id
    WHERE 1=1
  `;
  const params = [];
  if (start_date) { totalSql += ` AND e.due_date >= ?`; params.push(start_date); }
  if (end_date) { totalSql += ` AND e.due_date <= ?`; params.push(end_date); }

  // 按类型统计
  let typeSql = `
    SELECT 
      t.id as type_id,
      t.name as type_name,
      COUNT(*) as count,
      SUM(e.amount) as total_amount,
      SUM(
        CASE 
          WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(p.paid_amount, 0)
        END
      ) as paid_amount,
      SUM(
        e.amount - CASE 
          WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(p.paid_amount, 0)
        END
      ) as pending_amount
    FROM expenses e
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as paid_amount 
      FROM payments 
      GROUP BY expense_id
    ) p ON e.id = p.expense_id
    WHERE 1=1
  `;
  const typeParams = [];
  if (start_date) { typeSql += ` AND e.due_date >= ?`; typeParams.push(start_date); }
  if (end_date) { typeSql += ` AND e.due_date <= ?`; typeParams.push(end_date); }
  typeSql += ` GROUP BY t.id ORDER BY total_amount DESC`;

  // 按人员统计
  let personSql = `
    SELECT 
      p.id as person_id,
      p.name as person_name,
      COUNT(*) as count,
      SUM(e.amount) as total_amount,
      SUM(
        CASE 
          WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(py.paid_amount, 0)
        END
      ) as paid_amount,
      SUM(
        e.amount - CASE 
          WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(py.paid_amount, 0)
        END
      ) as pending_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as paid_amount 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE 1=1
  `;
  const personParams = [];
  if (start_date) { personSql += ` AND e.due_date >= ?`; personParams.push(start_date); }
  if (end_date) { personSql += ` AND e.due_date <= ?`; personParams.push(end_date); }
  personSql += ` GROUP BY p.id ORDER BY total_amount DESC`;

  db.get(totalSql, params, (err, total) => {
    if (err) return res.status(500).json({ error: err.message });
    
    db.all(typeSql, typeParams, (err, byType) => {
      if (err) return res.status(500).json({ error: err.message });
      
      db.all(personSql, personParams, (err, byPerson) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ total, byType, byPerson });
      });
    });
  });
});

// 获取即将到期的费用（提醒功能）- 包含已过期但未付完的
app.get('/api/reminders', (req, res) => {
  const days = parseInt(req.query.days) || 3;
  const today = new Date().toISOString().split('T')[0];
  const future = new Date();
  future.setDate(future.getDate() + days);
  const futureStr = future.toISOString().split('T')[0];

  db.all(`
    SELECT 
      e.*, 
      p.name as person_name, 
      t.name as type_name,
      julianday(e.due_date) - julianday(?) as days_left,
      CASE 
        WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
        ELSE COALESCE(py.paid_amount, 0)
      END as paid_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as paid_amount 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE (
      CASE 
        WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
        ELSE COALESCE(py.paid_amount, 0)
      END
    ) < e.amount
    AND (
      -- 即将到期的（今天到未来N天）
      (e.due_date <= ? AND e.due_date >= ?)
      OR
      -- 已过期但未付完的（到期日已过但还有未付金额）
      (e.due_date < ? AND (
        CASE 
          WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(py.paid_amount, 0)
        END
      ) < e.amount)
    )
    ORDER BY 
      CASE WHEN e.due_date < ? THEN 0 ELSE 1 END ASC,
      e.due_date ASC
  `, [today, futureStr, today, today, today], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 按类型获取明细
app.get('/api/statistics/by-type/:typeId', (req, res) => {
  console.log('收到按类型统计请求:', req.params.typeId, '筛选:', req.query.status);
  const { typeId } = req.params;
  const { start_date, end_date, status } = req.query;
  
  let sql = `
    SELECT 
      e.*, 
      p.name as person_name, 
      t.name as type_name,
      COALESCE(py.total_paid, 0) as paid_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as total_paid 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE e.type_id = ?
  `;
  const params = [typeId];
  
  if (start_date) { sql += ` AND e.due_date >= ?`; params.push(start_date); }
  if (end_date) { sql += ` AND e.due_date <= ?`; params.push(end_date); }
  sql += ` ORDER BY e.due_date DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('按类型统计查询错误:', err);
      return res.status(500).json({ error: err.message });
    }
    console.log('按类型统计返回:', rows.length, '条记录');
    
    // 处理每条记录的状态
    let processed = rows.map(row => {
      let paidAmount = parseFloat(row.paid_amount || 0);
      const totalAmount = parseFloat(row.amount);
      if (row.status === 'paid' && paidAmount === 0) {
        paidAmount = totalAmount;
      }
      const isFullyPaid = paidAmount >= totalAmount;
      const isPartiallyPaid = paidAmount > 0 && !isFullyPaid;
      
      return {
        ...row,
        paid_amount: paidAmount,
        pending_amount: totalAmount - paidAmount,
        status_text: isFullyPaid ? '已支付' : (isPartiallyPaid ? '部分支付' : '待支付'),
        is_fully_paid: isFullyPaid,
        is_partially_paid: isPartiallyPaid
      };
    });
    
    // 根据状态筛选 - 按类型统计
    if (status === 'paid') {
      // 已支付：只要付过钱的都算（包括完全支付和部分支付）
      processed = processed.filter(row => row.paid_amount > 0);
    } else if (status === 'pending') {
      // 未支付：一分钱都没付的
      processed = processed.filter(row => row.paid_amount === 0);
    }
    
    res.json(processed);
  });
});

// 按人员获取明细
app.get('/api/statistics/by-person/:personId', (req, res) => {
  console.log('收到按人员统计请求:', req.params.personId, '筛选:', req.query.status);
  const { personId } = req.params;
  const { start_date, end_date, status } = req.query;
  
  let sql = `
    SELECT 
      e.*, 
      p.name as person_name, 
      t.name as type_name,
      COALESCE(py.total_paid, 0) as paid_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as total_paid 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE e.person_id = ?
  `;
  const params = [personId];
  
  if (start_date) { sql += ` AND e.due_date >= ?`; params.push(start_date); }
  if (end_date) { sql += ` AND e.due_date <= ?`; params.push(end_date); }
  sql += ` ORDER BY e.due_date DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error('按人员统计查询错误:', err);
      return res.status(500).json({ error: err.message });
    }
    console.log('按人员统计返回:', rows.length, '条记录');
    
    // 处理每条记录的状态
    let processed = rows.map(row => {
      let paidAmount = parseFloat(row.paid_amount || 0);
      const totalAmount = parseFloat(row.amount);
      if (row.status === 'paid' && paidAmount === 0) {
        paidAmount = totalAmount;
      }
      const isFullyPaid = paidAmount >= totalAmount;
      const isPartiallyPaid = paidAmount > 0 && !isFullyPaid;
      
      return {
        ...row,
        paid_amount: paidAmount,
        pending_amount: totalAmount - paidAmount,
        status_text: isFullyPaid ? '已支付' : (isPartiallyPaid ? '部分支付' : '待支付'),
        is_fully_paid: isFullyPaid,
        is_partially_paid: isPartiallyPaid
      };
    });
    
    // 根据状态筛选
    if (status === 'paid') {
      // 已支付：只要付过钱的都算（包括完全支付和部分支付）
      processed = processed.filter(row => row.paid_amount > 0);
    } else if (status === 'pending') {
      // 未支付：一分钱都没付的
      processed = processed.filter(row => row.paid_amount === 0);
    }
    
    res.json(processed);
  });
});

// 导出CSV
app.get('/api/export', (req, res) => {
  const { start_date, end_date } = req.query;
  let sql = `
    SELECT 
      e.*, 
      p.name as person_name, 
      t.name as type_name,
      CASE 
        WHEN e.status = 'paid' AND COALESCE(py.paid_amount, 0) = 0 THEN e.amount
        ELSE COALESCE(py.paid_amount, 0)
      END as paid_amount
    FROM expenses e
    JOIN persons p ON e.person_id = p.id
    JOIN expense_types t ON e.type_id = t.id
    LEFT JOIN (
      SELECT expense_id, SUM(amount) as paid_amount 
      FROM payments 
      GROUP BY expense_id
    ) py ON e.id = py.expense_id
    WHERE 1=1
  `;
  const params = [];
  if (start_date) { sql += ` AND e.due_date >= ?`; params.push(start_date); }
  if (end_date) { sql += ` AND e.due_date <= ?`; params.push(end_date); }
  sql += ` ORDER BY e.due_date DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    
    const headers = ['ID', '人员', '类型', '总金额', '已支付', '待支付', '到期日', '描述', '状态', '支付时间', '创建时间'];
    const csvContent = [
      headers.join(','),
      ...rows.map(r => {
        const paidAmount = parseFloat(r.paid_amount || 0);
        const totalAmount = parseFloat(r.amount);
        const pendingAmount = totalAmount - paidAmount;
        let statusText = '待支付';
        if (paidAmount >= totalAmount) statusText = '已支付';
        else if (paidAmount > 0) statusText = '部分支付';
        
        return [
          r.id,
          `"${r.person_name}"`,
          `"${r.type_name}"`,
          totalAmount,
          paidAmount.toFixed(2),
          pendingAmount.toFixed(2),
          r.due_date,
          `"${r.description || ''}"`,
          statusText,
          r.paid_at || '',
          r.created_at
        ].join(',');
      })
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=expenses_${new Date().toISOString().split('T')[0]}.csv`);
    res.send('\uFEFF' + csvContent); // BOM for Excel
  });
});

// ===== 收入管理 API =====

// 获取收入记录
app.get('/api/incomes', (req, res) => {
  const { start_date, end_date } = req.query;
  let sql = `SELECT * FROM incomes WHERE 1=1`;
  const params = [];
  
  if (start_date) { sql += ` AND date >= ?`; params.push(start_date); }
  if (end_date) { sql += ` AND date <= ?`; params.push(end_date); }
  sql += ` ORDER BY date DESC, created_at DESC`;
  
  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// 添加收入记录
app.post('/api/incomes', (req, res) => {
  const { source, amount, date, description } = req.body;
  db.run(
    `INSERT INTO incomes (source, amount, date, description) VALUES (?, ?, ?, ?)`,
    [source, amount, date, description],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ id: this.lastID });
    }
  );
});

// 删除收入记录
app.delete('/api/incomes/:id', (req, res) => {
  const { id } = req.params;
  db.run(`DELETE FROM incomes WHERE id = ?`, [id], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ deleted: this.changes });
  });
});

// 更新收入记录
app.put('/api/incomes/:id', (req, res) => {
  const { id } = req.params;
  const { source, amount, date, description } = req.body;
  db.run(
    `UPDATE incomes SET source = ?, amount = ?, date = ?, description = ? WHERE id = ?`,
    [source, amount, date, description || '', id],
    function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ updated: this.changes });
    }
  );
});

// 获取资金概览（收入、支出、余额）
app.get('/api/finance-overview', (req, res) => {
  const { period } = req.query;
  
  // 根据时间段计算待支付费用的日期范围（按到期日）
  let pendingWhere = '';
  let pendingParams = [];
  let includeOverdue = false; // 是否包含已过期费用
  
  const today = new Date().toISOString().split('T')[0];
  
  if (period && period !== 'all') {
    let startDate, endDate;
    
    switch(period) {
      case 'today':
        // 今天到期 + 所有已过期未支付
        startDate = today;
        endDate = today;
        includeOverdue = true;
        break;
      case 'week':
        // 本周一到周日到期 + 所有已过期未支付
        const d = new Date();
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1); // 本周一
        startDate = new Date(d.setDate(diff)).toISOString().split('T')[0];
        d.setDate(d.getDate() + 6); // 本周日
        endDate = d.toISOString().split('T')[0];
        includeOverdue = true;
        break;
      case 'two_weeks':
        // 今天到两周后到期 + 所有已过期未支付
        startDate = today;
        const twoWeeksLater = new Date();
        twoWeeksLater.setDate(twoWeeksLater.getDate() + 14);
        endDate = twoWeeksLater.toISOString().split('T')[0];
        includeOverdue = true;
        break;
      case 'month':
        // 本月1号到月底到期 + 所有已过期未支付
        startDate = new Date().toISOString().slice(0, 7) + '-01';
        const lastDay = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0);
        endDate = lastDay.toISOString().split('T')[0];
        includeOverdue = true;
        break;
      default:
        startDate = null;
    }
    
    if (startDate && endDate) {
      if (includeOverdue) {
        // 包含：已过期未支付 或 到期日在指定范围内未支付
        pendingWhere = `AND ((e.due_date < ? AND (
          CASE 
            WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
            ELSE COALESCE(p.paid_amount, 0)
          END
        ) < e.amount) OR (e.due_date >= ? AND e.due_date <= ?))`;
        pendingParams = [today, startDate, endDate];
      } else {
        pendingWhere = 'AND e.due_date >= ? AND e.due_date <= ?';
        pendingParams = [startDate, endDate];
      }
    } else if (startDate) {
      pendingWhere = 'AND e.due_date = ?';
      pendingParams = [startDate];
    }
  }
  
  // 总收入（累积所有收入）
  db.get(`SELECT SUM(amount) as total_income FROM incomes`, [], (err, incomeResult) => {
    if (err) return res.status(500).json({ error: err.message });
    
    // 总支出（已支付，使用payments表计算，兼容原有数据）
    db.get(`
      SELECT SUM(
        CASE 
          WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
          ELSE COALESCE(p.paid_amount, 0)
        END
      ) as total_paid 
      FROM expenses e
      LEFT JOIN (
        SELECT expense_id, SUM(amount) as paid_amount 
        FROM payments 
        GROUP BY expense_id
      ) p ON e.id = p.expense_id
    `, [], (err, paidResult) => {
      if (err) return res.status(500).json({ error: err.message });
      
      // 待支付费用（按到期日筛选，包含已过期未支付 + 指定范围内到期未支付）
      const basePendingSql = `
        SELECT SUM(
          e.amount - CASE 
            WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
            ELSE COALESCE(p.paid_amount, 0)
          END
        ) as total_pending 
        FROM expenses e 
        LEFT JOIN (
          SELECT expense_id, SUM(amount) as paid_amount 
          FROM payments 
          GROUP BY expense_id
        ) p ON e.id = p.expense_id
        WHERE (
          CASE 
            WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
            ELSE COALESCE(p.paid_amount, 0)
          END
        ) < e.amount ${pendingWhere}`;
      
      const pendingSql = pendingWhere ? basePendingSql : `
        SELECT SUM(
          e.amount - CASE 
            WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
            ELSE COALESCE(p.paid_amount, 0)
          END
        ) as total_pending 
        FROM expenses e 
        LEFT JOIN (
          SELECT expense_id, SUM(amount) as paid_amount 
          FROM payments 
          GROUP BY expense_id
        ) p ON e.id = p.expense_id
        WHERE (
          CASE 
            WHEN e.status = 'paid' AND COALESCE(p.paid_amount, 0) = 0 THEN e.amount
            ELSE COALESCE(p.paid_amount, 0)
          END
        ) < e.amount`;
      
      db.get(pendingSql, pendingParams, (err, pendingResult) => {
        if (err) return res.status(500).json({ error: err.message });
        
        const totalIncome = incomeResult.total_income || 0;
        const totalPaid = paidResult.total_paid || 0;
        const totalPending = pendingResult.total_pending || 0;
        const balance = totalIncome - totalPaid;
        const isEnough = balance >= totalPending;
        
        res.json({
          total_income: totalIncome,
          total_paid: totalPaid,
          total_pending: totalPending,
          balance: balance,
          is_enough: isEnough,
          shortfall: isEnough ? 0 : totalPending - balance,
          period: period || 'all'
        });
      });
    });
  });
});

// 注册利润中心拆借管理路由
require("./routes/interCompanyLoans")(app, db);

// 启动服务器
app.listen(PORT, '0.0.0.0', () => {
  console.log(`费用管理系统运行在 http://0.0.0.0:${PORT}`);
});

// 优雅关闭
process.on('SIGINT', () => {
  console.log('\n正在关闭服务器...');
  db.close();
  process.exit(0);
});
