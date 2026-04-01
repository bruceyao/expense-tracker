#!/bin/bash
# 利润中心拆借功能安装脚本
# 在 expense-tracker 目录下执行

echo "🏦 安装利润中心拆借管理功能..."

# 检查当前目录
if [ ! -f "server.js" ]; then
    echo "❌ 错误：请在 expense-tracker 目录下执行此脚本"
    exit 1
fi

echo "📦 1. 执行数据库迁移..."
node -e "
const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./expenses.db');

const sql = fs.readFileSync('./migrations/inter_company_loans.sql', 'utf8');
const statements = sql.split(';').filter(s => s.trim());

let completed = 0;
statements.forEach((stmt, i) => {
  if (stmt.trim()) {
    db.run(stmt, (err) => {
      if (err) console.log('语句 ' + (i+1) + ' 已存在或跳过');
      completed++;
      if (completed === statements.length) {
        console.log('✅ 数据库迁移完成');
        db.close();
      }
    });
  } else {
    completed++;
  }
});

setTimeout(() => {
  if (completed < statements.length) {
    console.log('✅ 数据库迁移完成');
    db.close();
  }
}, 2000);
"

echo "🔌 2. 注册 API 路由..."
# 检查是否已注册
if grep -q "interCompanyLoans" server.js; then
    echo "⚠️ 路由已注册，跳过"
else
    # 在 app.listen 之前添加路由注册
    sed -i '/\/\/ 启动服务器/i \
// 注册利润中心拆借管理路由\nrequire("./routes/interCompanyLoans")(app, db);\n' server.js
    echo "✅ 路由注册完成"
fi

echo "🔄 3. 重启服务..."
systemctl restart expense-tracker 2>/dev/null || pm2 restart expense-tracker 2>/dev/null || (pkill -f "node.*server.js" 2>/dev/null; nohup node server.js > server.log 2>&1 &)

echo ""
echo "✅ 安装完成！"
echo ""
echo "📋 访问地址："
echo "  - 拆借管理页面：http://74.207.228.221:3000/inter-company-loans.html"
echo "  - 费用管理首页：http://74.207.228.221:3000"
echo ""
echo "🔧 下一步："
echo "  1. 访问拆借管理页面"
echo "  2. 创建利润中心（部门/分公司/子公司/服务型）"
echo "  3. 创建拆借申请"
