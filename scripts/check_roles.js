const mysql = require('mysql2/promise');
require('dotenv').config({ path: '.env.local' });
require('dotenv').config({ path: '.env' });

async function run() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'payroll',
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306
  });

  const [mods] = await conn.query('SELECT pr_module_id, pr_module_code, pr_module_name FROM pr_module_master ORDER BY pr_module_id');
  console.log('MODULES (' + mods.length + '):', JSON.stringify(mods, null, 2));

  const [roles] = await conn.query('SELECT * FROM roles');
  console.log('ROLES:', JSON.stringify(roles, null, 2));

  // Role permissions for OWNER, MANAGER, EMPLOYEE
  const [rolePerms] = await conn.query(`
    SELECT rp.pr_role_name, pm.pr_module_code, pm.pr_module_name, rp.pr_can_view, rp.pr_can_create, rp.pr_can_edit, rp.pr_can_delete
    FROM pr_role_permission rp
    JOIN pr_module_master pm ON (pm.pr_module_id = rp.pr_module_id OR pm.pr_module_id = rp.pr_permission_id)
    ORDER BY rp.pr_role_name, pm.pr_module_id
  `);
  console.log('ROLE PERMS COUNT:', rolePerms.length);

  await conn.end();
}

run().catch(console.error);
