const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./expenses.db');

db.serialize(() => {
  db.run(`CREATE INDEX IF NOT EXISTS idx_expenses_status ON expenses(status)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_expenses_due_date ON expenses(due_date)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_expenses_person ON expenses(person_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses(type_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_incomes_date ON incomes(date)`);
  console.log('Indexes added!');
});

db.close();
