import http from 'node:http';
import pg from 'pg';
import * as webpush from 'web-push';
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const ROOT = dirname(fileURLToPath(import.meta.url));

export const gardenDate = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

const shiftDays = (baseDate, offsetDays) =>
  new Date(Date.parse(baseDate) + offsetDays * 86400000).toISOString().slice(0, 10);

const digest = value => createHash('sha256').update(value).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(Buffer.from(hash, 'hex'), scryptSync(password, salt, 64));
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function required(value, name, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    fail(`${name} is required (up to ${max} characters).`);
  }
  return value.trim();
}

function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  ) {
    fail('Enter a valid date.');
  }
  return value;
}

function time(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    fail('Enter a valid time.');
  }
  return value;
}

function identifier(value) {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    fail('Choose a valid record.');
  }
  return Number(value);
}

function choice(value, list) {
  if (!list.includes(value)) fail('Choose a valid option.');
  return value;
}

function plotPhoto(value) {
  if(value===null)return null;
  if(typeof value!=='string'||value.length>350000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) fail('Choose a JPEG photo under 256 KB.');
  const encoded=value.slice('data:image/jpeg;base64,'.length),bytes=Buffer.from(encoded,'base64');
  if(bytes.length>262144||bytes.length<4||bytes.toString('base64')!==encoded||bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||bytes.at(-2)!==255||bytes.at(-1)!==217) fail('Choose a valid JPEG photo.');
  return value;
}

function geometry(value) {
  if(!Array.isArray(value)||value.length!==4||!value.every(n=>typeof n==='number'&&Number.isFinite(n))) fail('Choose a valid plot position and size.');
  const [x,y,w,h]=value;
  if(x<0||y<0||w<3||h<3||x+w>100||y+h>1000) fail('Keep the plot inside the map with a minimum size of 3 by 3.');
  return value;
}

const taskTypes = [
  'Manual watering',
  'Fertilizer application',
  'Hydroponic nutrients',
  'General maintenance',
  'Harvest'
];

const BACKUP_TABLES = [
  ['users', 'user_id', ['user_id', 'full_name', 'email', 'password_hash', 'role', 'active', 'removed_at']],
  ['plants', 'plant_id', ['plant_id', 'crop_name', 'variety', 'notes']],
  ['plots', 'plot_id', ['plot_id', 'plot_code', 'zone', 'occupancy_status', 'map_slot', 'map_x', 'map_y', 'map_w', 'map_h', 'map_revision', 'removed_at', 'photo_data', 'photo_version', 'parent_plot_id']],
  ['crop_cycles', 'cycle_id', ['cycle_id', 'plant_id', 'origin_plot_id', 'current_plot_id', 'assigned_staff_id', 'planted_date', 'transplanted_date', 'harvest_date', 'cycle_status', 'planting_stage']],
  ['maintenance_tasks', 'task_id', ['task_id', 'plot_id', 'task_type', 'scheduled_date', 'scheduled_time', 'assigned_staff_id', 'substitute_staff_id', 'takeover_reason', 'status', 'is_flagged_for_admin', 'completed_at', 'reviewed_at', 'reviewed_by', 'cycle_id', 'covered_for_id']],
  ['task_adjustments', 'adjustment_id', ['adjustment_id', 'task_id', 'staff_id', 'reason', 'action', 'previous_schedule', 'new_schedule', 'created_at']],
  ['nutrient_logs', 'log_id', ['log_id', 'plot_id', 'staff_id', 'application_date', 'nutrient_type', 'product', 'notes', 'task_id', 'applied_at']],
  ['plot_entries', 'entry_id', ['entry_id', 'plot_id', 'cycle_id', 'description', 'watered_at', 'harvested_at', 'fertilizer', 'fertilized_at', 'recorded_at', 'recorded_by']],
  ['task_messages', 'message_id', ['message_id', 'task_id', 'staff_id', 'message', 'created_at', 'read_at', 'admin_reply', 'replied_at', 'replied_by', 'reply_read_at']],
  ['coverage_invites', 'invite_id', ['invite_id', 'task_id', 'staff_id', 'is_read']],
  ['map_paths', 'path_id', ['path_id', 'x1', 'y1', 'x2', 'y2']]
];

// Convert "?" placeholders into PostgreSQL "$1, $2, ..."
function toPgSql(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

function createRunner(client) {
  return {
    async get(sql, ...args) {
      const res = await client.query(toPgSql(sql), args);
      return res.rows[0] || null;
    },
    async all(sql, ...args) {
      const res = await client.query(toPgSql(sql), args);
      return res.rows;
    },
    async run(sql, ...args) {
      const res = await client.query(toPgSql(sql), args);
      return { changes: res.rowCount };
    }
  };
}

let pool;
export function getPool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL environment variable is missing.');
    }
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.DATABASE_URL.includes('localhost')
        ? false
        : { rejectUnauthorized: false }
    });
  }
  return pool;
}

const seededPools = new WeakSet();
// The garden catalog; migration 012 brings existing databases to the same list.
const newCrops = [
  ['Siling Labuyo', 'Capsicum frutescens', 'Full sun. Water when the topsoil is dry. Pick pods green or red about 3 months after transplanting.'],
  ['French lavender', 'Lavandula dentata', 'Full sun, sandy well-drained soil. Water sparingly; wet roots rot. Trim spent flower spikes.'],
  ['Italian oregano', 'Origanum x majoricum', 'Sun to light shade. Let the soil dry between waterings. Pinch tips to keep it bushy.'],
  ['Peppermint', 'Mentha x piperita', 'Partial shade, moist soil. Spreads fast, so keep it contained. Cut stems often for fresh growth.'],
  ['Garlic', 'Allium sativum', 'Plant cloves pointed end up, 2-3 cm deep. Water lightly. Harvest when half the leaves turn brown.'],
  ['Mayana', 'Coleus scutellarioides', 'Bright shade for best leaf colour. Keep the soil evenly moist. Pinch flower buds to keep leaves full.'],
  ['Ampalaya', 'Momordica charantia', 'Full sun. Grow on a trellis. Water often while fruiting. Harvest fruits young and green.']
];
async function migrateGardenMap(client) {
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');
  const applied = await client.query("SELECT name FROM schema_migrations WHERE name='001-garden-map'");
  if (!applied.rows.length) {
    await client.query(readFileSync(join(ROOT, 'migrations/001-garden-map.sql'), 'utf8'));
    await client.query("INSERT INTO schema_migrations(name) VALUES('001-garden-map')");
  }
  for (const name of ['002-accounts', '003-task-care', '004-crop-varieties', '005-map-editor', '006-plot-photos', '007-greenhouse-care', '008-task-coverage', '009-reports-and-demo-admin', '010-push', '011-remove-crop', '012-garden-crops', '013-restore-map-05', '014-place-map-05', '015-indexes', '016-message-replies', '017-photo-map-layout', '018-map-paths']) {
    const done = await client.query('SELECT name FROM schema_migrations WHERE name=$1', [name]);
    if (!done.rows.length) {
      await client.query(readFileSync(join(ROOT, `migrations/${name}.sql`), 'utf8'));
      await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
    }
  }
}

export async function seedDemo(dbPool, today = gardenDate()) {
  if (seededPools.has(dbPool)) return null;
  const client = await dbPool.connect();
  try {
    const password = '123';
    const accounts = [
      ['CUAI Admin', 'admin@gmail.com', 'Admin', 'admin@botaniq.local'],
      ['Heaven Ashley De Paz', 'heavenashley@gmail.com', 'Staff', 'mika@botaniq.local'],
      ['Brent Andrei Leur Furton', 'andreifurton@gmail.com', 'Staff', 'paolo@botaniq.local'],
      ['John Bernard Bacani', 'johntayag@gmail.com', 'Staff', 'sam@botaniq.local']
    ];
    await client.query('BEGIN');
    await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM users');
    if (rows[0].n > 0) {
      for (const [fullName, email, role, previousEmail] of accounts) {
        // Keep record IDs so existing garden assignments and history survive the account replacement.
        const result = await client.query(
          'UPDATE users SET full_name=$1,email=$2,password_hash=$3,role=$4,active=1 WHERE email=$5 RETURNING user_id',
          [fullName, email, hashPassword(password), role, previousEmail]
        );
        for (const user of result.rows) {
          await client.query('DELETE FROM sessions WHERE user_id=$1', [user.user_id]);
        }
      }
      await migrateGardenMap(client);
      await client.query('COMMIT');
      seededPools.add(dbPool);
      return null;
    }
    const day = offset => shiftDays(today, offset);
    const db = createRunner(client);

    for (const [fullName, email, role] of accounts) {
      await db.run(
        'INSERT INTO users(full_name,email,password_hash,role) VALUES(?,?,?,?)',
        fullName,
        email,
        hashPassword(password),
        role
      );
    }

    for (const row of newCrops) {
      await db.run('INSERT INTO plants(crop_name,variety,notes) VALUES(?,?,?)', ...row);
    }

    for (const row of [
      ['GH-01', 'Greenhouse', 'Occupied'],
      ['GH-02', 'Greenhouse', 'Vacant'],
      ['OP-01', 'Outdoor', 'Occupied'],
      ['OP-02', 'Outdoor', 'Occupied'],
      ['OP-03', 'Outdoor', 'Harvested'],
      ['OP-04', 'Outdoor', 'Vacant'],
      ['NR-01', 'Nursery', 'Occupied'],
      ['NR-02', 'Nursery', 'Occupied']
    ]) {
      await db.run('INSERT INTO plots(plot_code,zone,occupancy_status) VALUES(?,?,?)', ...row);
    }

    for (const row of [
      [1, 1, 1, 2, day(-25), null, 'Active in Plot'],
      [2, 3, 3, 3, day(-38), null, 'Active in Plot'],
      [3, 4, 4, 4, day(-30), null, 'Active in Plot'],
      [6, 7, 7, 2, day(-18), null, 'In Nursery'],
      [1, 8, 8, 3, day(-10), null, 'In Nursery'],
      [4, 5, 5, 4, day(-70), day(-9), 'Harvested'],
      [5, 6, 6, 3, day(-120), day(-60), 'Harvested']
    ]) {
      await db.run(
        'INSERT INTO crop_cycles(plant_id,origin_plot_id,current_plot_id,assigned_staff_id,planted_date,harvest_date,cycle_status) VALUES(?,?,?,?,?,?,?)',
        ...row
      );
    }

    for (const row of [
      [7, 'Manual watering', today, '08:00', 2],
      [1, 'Manual watering', today, '14:00', 2],
      [3, 'Manual watering', today, '16:00', 3],
      [4, 'General maintenance', today, '09:00', 4],
      [1, 'Hydroponic nutrients', day(1), '10:00', 2],
      [8, 'Manual watering', today, '08:30', 3]
    ]) {
      await db.run(
        'INSERT INTO maintenance_tasks(plot_id,task_type,scheduled_date,scheduled_time,assigned_staff_id) VALUES(?,?,?,?,?)',
        ...row
      );
    }

    await db.run(
      "UPDATE maintenance_tasks SET status='Completed',substitute_staff_id=4,takeover_reason='Brent is away today. I covered the nursery watering.',is_flagged_for_admin=1,completed_at=? WHERE task_id=6",
      `${today}T00:40:00.000Z`
    );

    await db.run(
      "INSERT INTO nutrient_logs(plot_id,staff_id,application_date,nutrient_type,product,notes) VALUES(1,2,?,'Hydroponic nutrient','Leafy greens nutrient solution','Routine application recorded; no measured usage volume.')",
      day(-2)
    );

    await migrateGardenMap(client);
    await client.query('COMMIT');
    seededPools.add(dbPool);
    return password;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function createHandler(dbPool, { today = gardenDate, secure = false } = {}) {
  const baseDb = createRunner(dbPool);

  const admin = user => {
    if (user.role !== 'Admin') fail('Administrator access required.', 403);
  };

  const staff = async (db, id) => {
    if (id === null || id === '') return null;
    const user = await db.get(
      "SELECT * FROM users WHERE user_id=? AND active=1 AND role='Staff'",
      identifier(id)
    );
    if (!user) fail('Choose an active staff member.');
    return user.user_id;
  };

  // Push is optional: without VAPID keys in the environment it silently does nothing.
  const pushTo = async (userId, title, body) => {
    const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv } = process.env;
    if (!pub || !priv || !userId) return;
    try {
      webpush.setVapidDetails('mailto:admin@botaniq.app', pub, priv);
      const subs = await baseDb.all('SELECT * FROM push_subscriptions WHERE user_id=?', userId);
      await Promise.all(subs.map(sub => webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title, body })).catch(err => {
        if ([404, 410].includes(err.statusCode)) return baseDb.run('DELETE FROM push_subscriptions WHERE endpoint=?', sub.endpoint);
      })));
    } catch {}
  };

  const plot = async (db, id) => {
    const p = await db.get('SELECT * FROM plots WHERE plot_id=? AND removed_at IS NULL FOR UPDATE', identifier(id));
    if (!p) fail('Plot not found.', 404);
    return p;
  };

  const plantable = p => p.zone !== 'Open space' && (p.zone !== 'Greenhouse' || p.parent_plot_id !== null);

  const recentCycle = async (db, id) => {
    const cutoff = shiftDays(today(), -42);
    const c = await db.get(
      'SELECT * FROM crop_cycles WHERE cycle_id=? AND (harvest_date IS NULL OR harvest_date>=?)',
      identifier(id),
      cutoff
    );
    if (!c) fail('Cycle not found or archived. Archived records are read-only.', 404);
    return c;
  };

  const transaction = async fn => {
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(createRunner(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };

  async function mutate(path, b, user) {
    if (path === '/api/plants') {
      admin(user);
      await baseDb.run(
        'INSERT INTO plants(crop_name,variety,notes) VALUES(?,?,?)',
        required(b.crop_name, 'Crop name', 80),
        String(b.variety || '').trim().slice(0, 80),
        String(b.notes || '').slice(0, 500)
      );
    } else if (path === '/api/update-plant') {
      admin(user);
      const r = await baseDb.run(
        'UPDATE plants SET crop_name=?,variety=?,notes=? WHERE plant_id=?',
        required(b.crop_name, 'Crop name', 80),
        String(b.variety || '').trim().slice(0, 80),
        String(b.notes || '').slice(0, 500),
        identifier(b.plant_id)
      );
      if (!r.changes) fail('Crop not found.', 404);
    } else if (path === '/api/remove-plant') {
      admin(user);
      await transaction(async tx => {
        const id = identifier(b.plant_id);
        if (!(await tx.get('SELECT plant_id FROM plants WHERE plant_id=? FOR UPDATE', id))) fail('Crop not found.', 404);
        if (await tx.get('SELECT cycle_id FROM crop_cycles WHERE plant_id=?', id)) fail('This crop has been planted before, so its records must stay. Only crops that were never planted can be deleted.', 409);
        await tx.run('DELETE FROM plants WHERE plant_id=?', id);
      });
    } else if (path === '/api/remove-crop') {
      admin(user);
      await transaction(async tx => {
        let c = await recentCycle(tx, b.cycle_id);
        await plot(tx, c.current_plot_id);
        c = await tx.get('SELECT * FROM crop_cycles WHERE cycle_id=? FOR UPDATE', c.cycle_id);
        if (c.harvest_date) fail('This crop has already left the plot.', 409);
        if (await tx.get("SELECT task_id FROM maintenance_tasks WHERE cycle_id=? AND task_type='Harvest' AND status='Pending'", c.cycle_id)) fail('Resolve the pending harvest task before removing this crop.', 409);
        // Closing the cycle keeps history; the date is clamped so the planted_date CHECK holds.
        const end = today() < (c.transplanted_date || c.planted_date) ? (c.transplanted_date || c.planted_date) : today();
        await tx.run("UPDATE crop_cycles SET harvest_date=?,cycle_status='Removed' WHERE cycle_id=?", end, c.cycle_id);
        await tx.run("UPDATE plots SET occupancy_status='Vacant' WHERE plot_id=?", c.current_plot_id);
      });
    } else if (path === '/api/plot-entry') {
      admin(user);
      const description = required(b.description, 'Description', 500);
      const photo=b.photo_data===undefined?undefined:plotPhoto(b.photo_data);
      const timestamp = (value, label) => {
        if (value === null || value === '') return null;
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/.test(value)) fail(`Enter a valid ${label}.`);
        date(value.slice(0, 10));
        if (!Number.isFinite(Date.parse(value)) || value.includes('T') && new Date(value).toISOString() !== value) fail(`Enter a valid ${label}.`);
        if (value.includes('T') ? Date.parse(value) > Date.now() : value > today()) fail(`${label} cannot be in the future.`);
        return value;
      };
      const watered = timestamp(b.watered_at, 'watering time');
      const harvested = timestamp(b.harvested_at, 'harvest time');
      const fertilizer = b.fertilizer === null || b.fertilizer === '' ? null : required(b.fertilizer, 'Fertilizer', 120);
      const fertilized = timestamp(b.fertilized_at, 'fertilizer time');
      if (Boolean(fertilizer) !== Boolean(fertilized)) fail('Choose None, or supply both fertilizer and application time.');
      await transaction(async tx => {
        const p = await tx.get('SELECT * FROM plots WHERE plot_id=? AND removed_at IS NULL FOR UPDATE', identifier(b.plot_id));
        if (!p) fail('Plot not found.', 404);
        if(photo!==undefined&&(!Number.isSafeInteger(b.photo_version)||b.photo_version!==p.photo_version)) fail('The plot photo changed. Reopen the plot and try again.',409);
        const cycle = await tx.get('SELECT cycle_id FROM crop_cycles WHERE current_plot_id=? AND harvest_date IS NULL', p.plot_id);
        const expectedCycle = b.cycle_id === null ? null : identifier(b.cycle_id);
        if ((cycle?.cycle_id ?? null) !== expectedCycle) fail('The crop changed while you were editing. Reopen the plot and try again.', 409);
        await tx.run(
          'INSERT INTO plot_entries(plot_id,cycle_id,description,watered_at,harvested_at,fertilizer,fertilized_at,recorded_at,recorded_by) VALUES(?,?,?,?,?,?,?,?,?)',
          p.plot_id, expectedCycle, description, watered, harvested, fertilizer, fertilized, new Date().toISOString(), user.user_id
        );
        if(photo!==undefined)await tx.run('UPDATE plots SET photo_data=?,photo_version=photo_version+1 WHERE plot_id=?',photo,p.plot_id);
      });
    } else if (path === '/api/plots') {
      admin(user);
      const bounds=b.bounds===undefined?[null,null,null,null]:geometry(b.bounds);
      await transaction(async tx=>{
        await tx.run('LOCK TABLE plots IN SHARE ROW EXCLUSIVE MODE');
        const parent=b.parent_plot_id==null?null:await plot(tx,b.parent_plot_id);
        if(parent&&(parent.zone!=='Greenhouse'||parent.parent_plot_id!==null)) fail('Choose a greenhouse for this bed.');
        if(parent&&(b.zone!=='Greenhouse'||bounds[0]===null||bounds[1]+bounds[3]>100)) fail('Keep the bed inside its greenhouse.');
        await tx.run(
          'INSERT INTO plots(plot_code,zone,parent_plot_id,map_slot,map_x,map_y,map_w,map_h) VALUES(?,?,?,CASE WHEN ?::integer IS NULL THEN (SELECT COALESCE(MAX(map_slot),27)+1 FROM plots) ELSE NULL END,?,?,?,?)',
          required(b.plot_code,'Plot code',30),choice(b.zone,['Outdoor','Greenhouse','Nursery','Open space']),parent?.plot_id??null,parent?.plot_id??null,...bounds
        );
      });
    } else if (path === '/api/plot-layout' || path === '/api/remove-plot') {
      admin(user);
      if(b.map_edit!==true) fail('Enter Edit map mode first.',409);
      await transaction(async tx=>{
        const p=await plot(tx,b.plot_id);
        if(!Number.isSafeInteger(b.revision)||b.revision!==p.map_revision) fail('This plot changed. Reload the map and try again.',409);
        if(path==='/api/plot-layout') {
          if(p.parent_plot_id&&geometry(b.bounds)[1]+b.bounds[3]>100) fail('Keep the bed inside its greenhouse.');
          await tx.run('UPDATE plots SET map_x=?,map_y=?,map_w=?,map_h=?,map_revision=map_revision+1 WHERE plot_id=?',...geometry(b.bounds),p.plot_id);
        } else {
          if(await tx.get('SELECT plot_id FROM plots WHERE parent_plot_id=? AND removed_at IS NULL',p.plot_id)) fail('Remove the greenhouse beds before removing their greenhouse.',409);
          if(await tx.get('SELECT cycle_id FROM crop_cycles WHERE current_plot_id=? AND harvest_date IS NULL',p.plot_id)) fail('Harvest or transplant the live crop before removing this plot.',409);
          if(await tx.get("SELECT task_id FROM maintenance_tasks WHERE plot_id=? AND status='Pending'",p.plot_id)) fail('Resolve pending tasks before removing this plot.',409);
          await tx.run('UPDATE plots SET removed_at=?,map_revision=map_revision+1 WHERE plot_id=?',new Date().toISOString(),p.plot_id);
        }
      });
    } else if (path === '/api/cycles') {
      admin(user);
      await transaction(async tx => {
        const p = await plot(tx, b.plot_id);
        if(!plantable(p)) fail('Choose a growing bed, outdoor plot or nursery.');
        if (p.occupancy_status === 'Occupied') fail('This plot is already occupied.');
        if (!(await tx.get('SELECT plant_id FROM plants WHERE plant_id=?', identifier(b.plant_id)))) {
          fail('Choose an existing crop.');
        }
        const planted = date(b.planted_date);
        if (planted > today()) fail('Planting date cannot be in the future.');
        const assignedStaff = await staff(tx, b.assigned_staff_id);
        await tx.run(
          'INSERT INTO crop_cycles(plant_id,origin_plot_id,current_plot_id,assigned_staff_id,planted_date,cycle_status,planting_stage) VALUES(?,?,?,?,?,?,?)',
          identifier(b.plant_id),
          p.plot_id,
          p.plot_id,
          assignedStaff,
          planted,
          p.zone === 'Nursery' ? 'In Nursery' : 'Active in Plot',
          choice(b.planting_stage, ['Seedling','Fully grown plant'])
        );
        await tx.run("UPDATE plots SET occupancy_status='Occupied' WHERE plot_id=?", p.plot_id);
      });
    } else if (path === '/api/transplant') {
      admin(user);
      await transaction(async tx => {
        const c = await recentCycle(tx, b.cycle_id);
        const source = await plot(tx, c.current_plot_id);
        const target = await plot(tx, b.target_plot_id);
        if (c.harvest_date || source.zone !== 'Nursery' || c.transplanted_date) {
          fail('Only a live nursery cycle can be transplanted.');
        }
        if (!plantable(target) || target.zone === 'Nursery' || target.occupancy_status === 'Occupied') {
          fail('Choose an available outdoor or greenhouse plot.');
        }
        await tx.run(
          "UPDATE crop_cycles SET current_plot_id=?,transplanted_date=?,cycle_status='Active in Plot' WHERE cycle_id=?",
          target.plot_id,
          today(),
          c.cycle_id
        );
        await tx.run("UPDATE plots SET occupancy_status='Vacant' WHERE plot_id=?", source.plot_id);
        await tx.run("UPDATE plots SET occupancy_status='Occupied' WHERE plot_id=?", target.plot_id);
      });
    } else if (path === '/api/harvest') {
      admin(user);
      await transaction(async tx => {
        let c = await recentCycle(tx, b.cycle_id);
        await plot(tx,c.current_plot_id);
        c = await tx.get('SELECT * FROM crop_cycles WHERE cycle_id=? FOR UPDATE',c.cycle_id);
        const harvested = date(b.harvest_date);
        if (c.harvest_date) fail('This cycle has already been harvested.');
        if (harvested < (c.transplanted_date || c.planted_date) || harvested > today()) {
          fail('Harvest must be between planting/transplanting and today.');
        }
        await tx.run(
          "UPDATE crop_cycles SET harvest_date=?,cycle_status='Harvested' WHERE cycle_id=?",
          harvested,
          c.cycle_id
        );
        await tx.run("UPDATE plots SET occupancy_status='Harvested' WHERE plot_id=?", c.current_plot_id);
      });
    } else if (path === '/api/cycle-assignment') {
      admin(user);
      const c = await recentCycle(baseDb, b.cycle_id);
      if (c.harvest_date) fail('A harvested cycle cannot be reassigned.');
      const assignedStaff = await staff(baseDb, b.assigned_staff_id);
      await baseDb.run('UPDATE crop_cycles SET assigned_staff_id=? WHERE cycle_id=?', assignedStaff, c.cycle_id);
    } else if (path === '/api/push-subscribe') {
      const k = b.keys || {};
      if (typeof b.endpoint !== 'string' || !b.endpoint.startsWith('https://') || b.endpoint.length > 1000 || typeof k.p256dh !== 'string' || typeof k.auth !== 'string') fail('Invalid notification subscription.');
      await baseDb.run('INSERT INTO push_subscriptions(endpoint,user_id,p256dh,auth) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth', b.endpoint, user.user_id, k.p256dh, k.auth);
    } else if (path === '/api/push-unsubscribe') {
      await baseDb.run('DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?', String(b.endpoint), user.user_id);
    } else if (path === '/api/tasks') {
      admin(user);
      const made=await transaction(async tx=>{
      const p = await plot(tx, b.plot_id);
      const assignedStaff = await staff(tx, b.assigned_staff_id);
      const type=choice(b.task_type, taskTypes),scheduled=date(b.scheduled_date);
      if(scheduled<today()) fail('Schedule tasks for today or a future date.');
      if(!plantable(p)&&type!=='General maintenance') fail('Schedule crop care on a growing bed, outdoor plot or nursery.');
      const crop=type==='Harvest'?await tx.get('SELECT cycle_id FROM crop_cycles WHERE current_plot_id=? AND harvest_date IS NULL',p.plot_id):null;
      if(type==='Harvest'&&!crop) fail('Choose a plot with a live crop to harvest.');
      await tx.run(
        'INSERT INTO maintenance_tasks(plot_id,task_type,scheduled_date,scheduled_time,assigned_staff_id,cycle_id) VALUES(?,?,?,?,?,?)',
        p.plot_id,
        type,
        scheduled,
        time(b.scheduled_time),
        assignedStaff,
        crop?.cycle_id??null
      );
      return {assignedStaff,type,scheduled,plotCode:p.plot_code};
      });
      await pushTo(made.assignedStaff,'New task assigned',`${made.type} · ${made.plotCode} on ${made.scheduled}`);
    } else if (path === '/api/map-path') {
      admin(user);
      const pts = [b.x1, b.y1, b.x2, b.y2].map(Number);
      if (pts.some(n => !Number.isFinite(n))) fail('Path coordinates are required.');
      const [x1, y1, x2, y2] = pts.map(n => Math.round(n * 10) / 10);
      if (x1 < 0 || x1 > 1000 || x2 < 0 || x2 > 1000 || y1 < 0 || y1 > 7000 || y2 < 0 || y2 > 7000) fail('Path must stay inside the map.');
      if (Math.hypot(x2 - x1, y2 - y1) < 15) fail('Drag a little further to draw a path.');
      const row = await baseDb.get('INSERT INTO map_paths(x1,y1,x2,y2) VALUES(?,?,?,?) RETURNING path_id', x1, y1, x2, y2);
      return { ok: true, path_id: row.path_id };
    } else if (path === '/api/remove-map-path') {
      admin(user);
      const result = await baseDb.run('DELETE FROM map_paths WHERE path_id=?', identifier(b.path_id));
      if (!result.changes) fail('Path not found.', 404);
    } else if (path === '/api/remove-task') {
      admin(user);
      const r = await baseDb.run("DELETE FROM maintenance_tasks WHERE task_id=? AND status='Pending'", identifier(b.task_id));
      if (!r.changes) fail('Only open tasks can be deleted.', 409);
    } else if (path === '/api/task-message') {
      if (user.role !== 'Staff') fail('Only staff can send a task message.', 403);
      const task = await baseDb.get('SELECT * FROM maintenance_tasks WHERE task_id=?', identifier(b.task_id));
      if (!task) fail('Task not found.', 404);
      if (task.assigned_staff_id !== user.user_id) fail('You can message the admin about your own tasks only.', 403);
      await baseDb.run('INSERT INTO task_messages(task_id,staff_id,message,created_at) VALUES(?,?,?,?)', task.task_id, user.user_id, required(b.message, 'Message', 1000), new Date().toISOString());
    } else if (path === '/api/read-message') {
      admin(user);
      const result = await baseDb.run('UPDATE task_messages SET read_at=? WHERE message_id=?', new Date().toISOString(), identifier(b.message_id));
      if (!result.changes) fail('Message not found.', 404);
    } else if (path === '/api/reply-message') {
      admin(user);
      const reply = required(b.reply, 'Reply', 1000);
      const msg = await baseDb.get('SELECT m.message_id,m.staff_id,p.plot_code,t.task_type FROM task_messages m JOIN maintenance_tasks t ON m.task_id=t.task_id JOIN plots p ON t.plot_id=p.plot_id WHERE m.message_id=?', identifier(b.message_id));
      if (!msg) fail('Message not found.', 404);
      const now = new Date().toISOString();
      await baseDb.run('UPDATE task_messages SET admin_reply=?,replied_at=?,replied_by=?,read_at=COALESCE(read_at,?),reply_read_at=NULL WHERE message_id=?', reply, now, user.user_id, now, msg.message_id);
      await pushTo(msg.staff_id, 'Admin replied to your message', `${msg.plot_code} · ${msg.task_type}`);
    } else if (path === '/api/read-reply') {
      const result = await baseDb.run('UPDATE task_messages SET reply_read_at=? WHERE message_id=? AND staff_id=? AND admin_reply IS NOT NULL', new Date().toISOString(), identifier(b.message_id), user.user_id);
      if (!result.changes) fail('Reply not found.', 404);
    } else if (path === '/api/read-invite') {
      const result = await baseDb.run('UPDATE coverage_invites SET is_read=true WHERE invite_id=? AND staff_id=?', identifier(b.invite_id), user.user_id);
      if (!result.changes) fail('Coverage request is no longer available.', 404);
    } else if (['/api/request-cover', '/api/complete', '/api/takeover', '/api/adjust', '/api/task-assignment'].includes(path)) {
      await transaction(async tx => {
        const task = await tx.get('SELECT * FROM maintenance_tasks WHERE task_id=? FOR UPDATE', identifier(b.task_id));
        if (!task) fail('Task not found.', 404);
        if (task.status !== 'Pending') fail('This task is already closed.', 409);
        if (['/api/complete', '/api/takeover'].includes(path) && task.scheduled_date < today()) {
          fail('Overdue tasks cannot be completed.', 409);
        }
        if (path === '/api/request-cover') {
          if (user.role !== 'Admin' && task.assigned_staff_id !== user.user_id) fail('Only the assignee or admin can request cover.',403);
          if (task.scheduled_date < today()) fail('This task is overdue.',409);
          const result = await tx.run(`INSERT INTO coverage_invites(task_id,staff_id)
            SELECT ?,user_id FROM users WHERE active=1 AND role='Staff' AND user_id IS DISTINCT FROM ?::integer
            ON CONFLICT DO NOTHING`,task.task_id,task.assigned_staff_id);
          if (!result.changes) fail('No additional staff are available to notify.',409);
          return;
        }
        if (path === '/api/task-assignment') {
          admin(user);
          const assignedStaff = await staff(tx, b.assigned_staff_id);
          await tx.run('DELETE FROM coverage_invites WHERE task_id=?',task.task_id);
          await tx.run('UPDATE maintenance_tasks SET assigned_staff_id=? WHERE task_id=?', assignedStaff, task.task_id);
          return;
        }
        if (path === '/api/takeover') {
          if (user.role !== 'Staff' || task.assigned_staff_id === user.user_id) fail('Choose a coverage request from another assignee.',403);
          const invite = await tx.get('SELECT invite_id FROM coverage_invites WHERE task_id=? AND staff_id=? AND invite_id=?',task.task_id,user.user_id,identifier(b.invite_id));
          if (!invite) fail('This coverage request is no longer available.',409);
          await tx.run(`UPDATE maintenance_tasks SET covered_for_id=assigned_staff_id,assigned_staff_id=?,substitute_staff_id=?,
            takeover_reason=?,is_flagged_for_admin=1,reviewed_at=NULL,reviewed_by=NULL WHERE task_id=?`,
            user.user_id,user.user_id,required(b.takeover_reason,'Takeover reason'),task.task_id);
          await tx.run('DELETE FROM coverage_invites WHERE task_id=?',task.task_id);
          return;
        } else {
          if (user.role !== 'Admin' && task.assigned_staff_id !== user.user_id) {
            fail('Only the assigned staff member can update this task.', 403);
          }
          if (path === '/api/complete') {
            if (task.scheduled_date > today()) fail('A future task cannot be completed yet.');
            await tx.run(
              "UPDATE maintenance_tasks SET status='Completed',completed_at=? WHERE task_id=?",
              new Date().toISOString(),
              task.task_id
            );
          } else {
            if (task.task_type !== 'Manual watering') fail('Weather adjustments apply to manual watering tasks.');
            const action = choice(b.action, ['Skip', 'Reschedule']);
            const reason = required(b.reason, 'Weather adjustment reason');
            const schedule = action === 'Reschedule' ? `${date(b.scheduled_date)} ${time(b.scheduled_time)}` : null;
            if (action === 'Skip' && task.scheduled_date > today()) fail('A future task cannot be skipped yet.');
            if (action === 'Reschedule' && b.scheduled_date < today()) fail('Reschedule for today or a future date.');
            await tx.run(
              'INSERT INTO task_adjustments(task_id,staff_id,reason,action,previous_schedule,new_schedule,created_at) VALUES(?,?,?,?,?,?,?)',
              task.task_id,
              user.user_id,
              reason,
              action,
              `${task.scheduled_date} ${task.scheduled_time}`,
              schedule,
              new Date().toISOString()
            );
            if (action === 'Skip') {
              await tx.run("UPDATE maintenance_tasks SET status='Skipped' WHERE task_id=?", task.task_id);
            } else {
              await tx.run(
                'UPDATE maintenance_tasks SET scheduled_date=?,scheduled_time=? WHERE task_id=?',
                b.scheduled_date,
                b.scheduled_time,
                task.task_id
              );
            }
          }
        }
        if (path === '/api/complete' || b.action === 'Skip') await tx.run('DELETE FROM coverage_invites WHERE task_id=?',task.task_id);
        if (path === '/api/complete' && ['Fertilizer application', 'Hydroponic nutrients'].includes(task.task_type)) {
          await tx.run('INSERT INTO nutrient_logs(plot_id,staff_id,application_date,nutrient_type,product,notes,task_id,applied_at) VALUES(?,?,?,?,?,?,?,?)', task.plot_id, user.user_id, today(), task.task_type === 'Fertilizer application' ? 'Fertilizer' : 'Hydroponic nutrient', required(b.product, 'Fertilizer or nutrient product', 120), String(b.notes || '').slice(0, 500), task.task_id, new Date().toISOString());
        }
        if (path === '/api/complete' && task.task_type==='Harvest') {
          await plot(tx,task.plot_id);
          const crop=await tx.get('SELECT * FROM crop_cycles WHERE cycle_id=? AND current_plot_id=? AND harvest_date IS NULL FOR UPDATE',task.cycle_id,task.plot_id);
          if(!crop) fail('This crop has already been harvested or moved. Ask an admin to update the task.',409);
          if((crop.transplanted_date||crop.planted_date)>today()) fail('This crop cannot be harvested yet.');
          await tx.run("UPDATE crop_cycles SET harvest_date=?,cycle_status='Harvested' WHERE cycle_id=?",today(),crop.cycle_id);
          await tx.run("UPDATE plots SET occupancy_status='Harvested' WHERE plot_id=?",task.plot_id);
        }
      });
    } else if (path === '/api/review') {
      admin(user);
      const result = await baseDb.run(
        'UPDATE maintenance_tasks SET is_flagged_for_admin=0,reviewed_at=?,reviewed_by=? WHERE task_id=? AND is_flagged_for_admin=1',
        new Date().toISOString(),
        user.user_id,
        identifier(b.task_id)
      );
      if (!result.changes) fail('Flagged takeover not found.', 404);
    } else if (path === '/api/nutrients') {
      const p = await plot(baseDb, b.plot_id);
      const applied = date(b.application_date);
      if (applied > today()) fail('Application date cannot be in the future.');
      await baseDb.run(
        'INSERT INTO nutrient_logs(plot_id,staff_id,application_date,nutrient_type,product,notes) VALUES(?,?,?,?,?,?)',
        p.plot_id,
        user.user_id,
        applied,
        choice(b.nutrient_type, ['Fertilizer', 'Hydroponic nutrient']),
        required(b.product, 'Fertilizer or nutrient name', 120),
        String(b.notes || '').slice(0, 500)
      );
    } else if (path === '/api/users') {
      admin(user);
      const email = required(b.email, 'Email', 150).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email.');
      if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) {
        fail('Password must contain 8–128 characters.');
      }
      await baseDb.run(
        'INSERT INTO users(full_name,email,password_hash,role) VALUES(?,?,?,?)',
        required(b.full_name, 'Full name', 100),
        email,
        hashPassword(b.password),
        choice(b.role, ['Admin', 'Staff'])
      );
    } else if (path === '/api/remove-user') {
      admin(user);
      const id = identifier(b.user_id);
      if (id === user.user_id) fail('You cannot remove your own account.');
      await transaction(async tx => {
        await tx.run('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
        if (!await tx.get('SELECT user_id FROM users WHERE user_id=? AND active=1', user.user_id)) fail('Please sign in again.', 401);
        // Retain the author identity for permanent garden history, but remove access and contact details.
        const result = await tx.run('UPDATE users SET active=0,removed_at=?,email=?,password_hash=? WHERE user_id=? AND removed_at IS NULL', new Date().toISOString(), `removed-${id}@removed.invalid`, hashPassword(randomBytes(32).toString('hex')), id);
        if (!result.changes) fail('Account not found.', 404);
        await tx.run('DELETE FROM sessions WHERE user_id=?', id);
        await tx.run("UPDATE maintenance_tasks SET assigned_staff_id=NULL WHERE assigned_staff_id=? AND status='Pending'", id);
        await tx.run('UPDATE crop_cycles SET assigned_staff_id=NULL WHERE assigned_staff_id=? AND harvest_date IS NULL', id);
      });
    } else if (path === '/api/profile') {
      const name = required(b.full_name, 'Full name', 100);
      const email = required(b.email, 'Email', 150).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Enter a valid email.');
      const changingPassword = b.password !== undefined && b.password !== '';
      if (changingPassword && (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128)) fail('Password must contain 8–128 characters.');
      let signedOut = false;
      await transaction(async tx => {
        const current = await tx.get('SELECT * FROM users WHERE user_id=? AND active=1 FOR UPDATE', user.user_id);
        if (!current) fail('Please sign in again.', 401);
        signedOut = changingPassword || email !== current.email.toLowerCase();
        if (signedOut && (typeof b.current_password !== 'string' || b.current_password.length > 128 || !verifyPassword(b.current_password, current.password_hash))) fail('Current password is incorrect.');
        await tx.run('UPDATE users SET full_name=?,email=?,password_hash=? WHERE user_id=?', name, email, changingPassword ? hashPassword(b.password) : current.password_hash, user.user_id);
        if (signedOut) await tx.run('DELETE FROM sessions WHERE user_id=?', user.user_id);
      });
      return { ok: true, signed_out: signedOut };
    } else if (path === '/api/password') {
      const current = await baseDb.get('SELECT password_hash FROM users WHERE user_id=?', user.user_id);
      if (
        typeof b.current_password !== 'string' ||
        b.current_password.length > 128 ||
        !verifyPassword(b.current_password, current.password_hash)
      ) {
        fail('Current password is incorrect.');
      }
      if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 128) {
        fail('Password must contain 8–128 characters.');
      }
      await transaction(async tx => {
        await tx.run('UPDATE users SET password_hash=? WHERE user_id=?', hashPassword(b.password), user.user_id);
        await tx.run('DELETE FROM sessions WHERE user_id=?', user.user_id);
      });
    } else if (path === '/api/restore') {
      admin(user);
      if (b.version !== 1 || !b.tables || typeof b.tables !== 'object') fail('Invalid backup file format.');
      for (const [table] of BACKUP_TABLES) {
        if (!Array.isArray(b.tables[table])) fail(`Backup is missing the ${table} table.`);
      }
      if (!b.tables.users.some(u => u && u.role === 'Admin' && Number(u.active) === 1 && !u.removed_at)) {
        fail('Backup must include at least one active administrator account.');
      }
      await transaction(async tx => {
        await tx.run('DELETE FROM sessions');
        await tx.run('DELETE FROM push_subscriptions');
        for (const [table] of [...BACKUP_TABLES].reverse()) {
          await tx.run(`DELETE FROM ${table}`);
        }
        for (const [table, pk, cols] of BACKUP_TABLES) {
          const rows = table === 'plots'
            ? [...b.tables.plots].sort((a, c) => (a.parent_plot_id == null ? 0 : 1) - (c.parent_plot_id == null ? 0 : 1))
            : b.tables[table];
          const placeholders = cols.map(() => '?').join(',');
          const sql = `INSERT INTO ${table}(${cols.join(',')}) VALUES(${placeholders})`;
          for (const row of rows) {
            if (!row || typeof row !== 'object') fail(`Invalid row in ${table}.`);
            await tx.run(sql, ...cols.map(col => row[col] === undefined ? null : row[col]));
          }
          await tx.run(`SELECT setval(pg_get_serial_sequence('${table}', '${pk}'), COALESCE((SELECT MAX(${pk}) FROM ${table}), 1), (SELECT COUNT(*) > 0 FROM ${table}))`);
        }
      });
      return { ok: true, signed_out: true };
    } else {
      fail('Endpoint not found.', 404);
    }
    return { ok: true };
  }

  return async (req, res) => {
    const json = (data, status = 200) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
      res.end(JSON.stringify(data));
    };

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );

    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;

      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') fail('Method not allowed.', 405);
        const pages = [
          '/',
          '/index.html',
          '/login.html',
          '/admin-dashboard.html',
          '/staff-dashboard.html',
          '/plot-info.html',
          '/edit-plot.html',
          '/tasks.html',
          '/reports.html',
          '/inventory.html',
          '/staff.html',
          '/archive.html',
          '/nutrients.html'
        ];
        const assets = {
          '/css/style.css': ['css/style.css', 'text/css'],
          '/js/script.js': ['js/script.js', 'text/javascript'],
          '/js/garden.js': ['js/garden.js', 'text/javascript'],
          '/sw.js': ['sw.js', 'text/javascript'],
          '/img/testinglang.png': ['img/testinglang.png', 'image/png'],
          '/img/qcu.png': ['img/qcu.png', 'image/png'],
          '/img/qculogo.png': ['img/qculogo.png', 'image/png'],
          '/img/Logo.png': ['img/Logo.png', 'image/png'],
          '/img/landing_botaniq.png': ['img/landing_botaniq.png', 'image/png'],
          '/img/landing_welcomemsg.png': ['img/landing_welcomemsg.png', 'image/png'],
          '/img/mainpage_bg.png': ['img/mainpage_bg.png', 'image/png'],
          '/img/login_bg.png': ['img/login_bg.png', 'image/png'],
          '/img/favicon.png': ['img/favicon.png', 'image/png'] 
        };
        const asset = pages.includes(path) ? ['index.html', 'text/html'] : assets[path];
        if (!asset) fail('Page not found.', 404);
        res.writeHead(200, {
          'Content-Type': `${asset[1]}; charset=utf-8`,
          'Cache-Control': 'no-cache'
        });
        res.end(req.method === 'HEAD' ? '' : readFileSync(join(ROOT, asset[0])));
        return;
      }

      await seedDemo(dbPool, today());

      if (!['GET', 'POST'].includes(req.method)) fail('Method not allowed.', 405);
      const isSecure =
        secure ||
        req.headers['x-forwarded-proto'] === 'https' ||
        Boolean(process.env.VERCEL);

      const bodyLimit = path === '/api/restore' ? 5000000 : path === '/api/plot-entry' ? 370000 : 16384;
      let b = {};
      if (req.method === 'POST') {
        if (req.headers.origin && req.headers.origin !== `${isSecure ? 'https' : 'http'}://${req.headers.host}`) {
          fail('Cross-origin request rejected.', 403);
        }
        if (!req.headers['content-type']?.startsWith('application/json')) fail('Send JSON content.', 415);
        if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
          b = req.body;
        } else {
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (Buffer.byteLength(raw) > bodyLimit) fail('Request too large.', 413);
          }
          try {
            b = JSON.parse(raw);
          } catch {
            fail('Invalid JSON.');
          }
        }
        if (!b || typeof b !== 'object' || Array.isArray(b)) fail('Invalid request.');
        if(Buffer.byteLength(JSON.stringify(b))>bodyLimit)fail('Request too large.',413);
      }

      const token = /(?:^|; )botaniq_session=([^;]+)/.exec(req.headers.cookie || '')?.[1];
      const user = token
        ? await baseDb.get(
            'SELECT u.user_id,u.full_name,u.email,u.role FROM sessions s JOIN users u ON s.user_id=u.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1',
            digest(token),
            Date.now()
          )
        : null;

      const cookie = value =>
        res.setHeader(
          'Set-Cookie',
          `botaniq_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? 28800 : 0}${
            isSecure ? '; Secure' : ''
          }`
        );

      if (path === '/api/login' && req.method === 'POST') {
        const key = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket.remoteAddress;
        const email = required(b.email, 'Email', 150).toLowerCase();
        const password = b.password;
        if (typeof password !== 'string' || !password.length || password.length > 128) {
          fail('Enter a valid password.');
        }
        const result = await transaction(async tx => {
          const now = Date.now();
          const expires = now + 15 * 60 * 1000;
          await tx.run('DELETE FROM login_failures WHERE expires_at<=?',now);
          const attempt = await tx.get(`INSERT INTO login_failures(client_key,expires_at) VALUES(?,?)
            ON CONFLICT(client_key) DO UPDATE SET client_key=EXCLUDED.client_key RETURNING failures,expires_at`,key,expires);
          if (attempt.failures >= 3) return { locked: Number(attempt.expires_at) };
          const account = await tx.get('SELECT * FROM users WHERE email=? AND active=1',email);
          if (!account || !verifyPassword(password,account.password_hash)) {
            await tx.run(`UPDATE login_failures SET failures=failures+1,
              expires_at=CASE WHEN failures=2 THEN ? ELSE expires_at END WHERE client_key=?`,expires,key);
            return { locked: attempt.failures === 2 && expires };
          }
          await tx.run('DELETE FROM login_failures WHERE client_key=?',key);
          return { account };
        });
        if (result.locked) {
          const mins = Math.max(1, Math.ceil((result.locked - Date.now()) / 60000));
          fail(`Too many sign-in attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`,429);
        }
        if (!result.account) fail('Email or password is incorrect.',401);
        const account = result.account;

        const value = randomBytes(32).toString('hex');
        await baseDb.run('DELETE FROM sessions WHERE expires_at<?', Date.now());
        if (token) await baseDb.run('DELETE FROM sessions WHERE token_hash=?', digest(token));
        await baseDb.run('INSERT INTO sessions VALUES(?,?,?)', digest(value), account.user_id, Date.now() + 28800000);
        cookie(value);
        json({ ok: true });
        return;
      }

      if (!user) fail('Please sign in to continue.', 401);

      // shortcut: cleanup runs on authenticated requests; add a scheduled job if idle-time deletion is needed.
      await baseDb.run("UPDATE maintenance_tasks SET status='Missed' WHERE status='Pending' AND scheduled_date<=?",shiftDays(today(),-3));
      // Missed work is kept for a week, then deleted with its notes and cover requests.
      await baseDb.run("DELETE FROM maintenance_tasks WHERE status='Missed' AND scheduled_date<=?",shiftDays(today(),-7));

      if (path === '/api/logout' && req.method === 'POST') {
        await baseDb.run('DELETE FROM sessions WHERE token_hash=?', digest(token));
        cookie('');
        json({ ok: true });
        return;
      }

      if(req.method==='GET'&&path==='/api/plot-photo') {
        if(!user)fail('Please sign in to continue.',401);
        const p=await baseDb.get('SELECT photo_data FROM plots WHERE plot_id=?',identifier(url.searchParams.get('id')));
        if(!p?.photo_data)fail('Plot photo not found.',404);
        res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private, no-cache'});
        res.end(Buffer.from(p.photo_data.split(',')[1],'base64'));return;
      }

      if (req.method === 'GET' && path === '/api/backup') {
        admin(user);
        const client = await dbPool.connect();
        try {
          await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
          const tx = createRunner(client);
          const tables = {};
          for (const [table, pk, cols] of BACKUP_TABLES) {
            tables[table] = await tx.all(`SELECT ${cols.join(',')} FROM ${table} ORDER BY ${pk}`);
          }
          await client.query('COMMIT');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Disposition': `attachment; filename="botaniq-backup-${today()}.json"`
          });
          res.end(JSON.stringify({ version: 1, exported_at: new Date().toISOString(), tables }));
          return;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      }

      if (req.method === 'GET' && path === '/api/tasks') {
        const isAdmin = user.role === 'Admin';
        const currentToday = today();
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '20', 10) || 20));
        const status = url.searchParams.get('status') || 'All';
        const staffId = isAdmin && url.searchParams.get('staff_id') ? identifier(url.searchParams.get('staff_id')) : null;
        const q = (url.searchParams.get('q') || '').trim();
        const where = ['(? OR t.assigned_staff_id=?)'];
        const args = [isAdmin, user.user_id];
        if (staffId) { where.push('t.assigned_staff_id=?'); args.push(staffId); }
        if (status === 'Open' || status === 'Assigned') { where.push("t.status='Pending'"); }
        else if (status === 'Missed') { where.push("(t.status='Missed' OR (t.status='Pending' AND t.scheduled_date<?))"); args.push(currentToday); }
        else if (status === 'Done') { where.push("t.status IN ('Completed','Skipped')"); }
        if (q) {
          const pattern = `%${q.toLowerCase()}%`;
          where.push('(LOWER(t.task_type) LIKE ? OR LOWER(p.plot_code::text) LIKE ? OR LOWER(COALESCE(u.full_name,\'\')) LIKE ?)');
          args.push(pattern, pattern, pattern);
        }
        const from = `FROM maintenance_tasks t JOIN plots p ON t.plot_id=p.plot_id LEFT JOIN users u ON t.assigned_staff_id=u.user_id LEFT JOIN users s ON t.substitute_staff_id=s.user_id LEFT JOIN users prev ON prev.user_id=t.covered_for_id WHERE ${where.join(' AND ')}`;
        const countRow = await baseDb.get(`SELECT COUNT(*)::int AS total ${from}`, ...args);
        const total = countRow.total;
        const pages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, pages);
        const items = await baseDb.all(
          `SELECT t.*,p.plot_code,p.zone,u.full_name AS assigned_staff,s.full_name AS substitute_staff,prev.full_name AS covered_for,EXISTS(SELECT 1 FROM coverage_invites i WHERE i.task_id=t.task_id) AS needs_cover ${from} ORDER BY t.scheduled_date DESC,t.scheduled_time DESC,t.task_id DESC LIMIT ? OFFSET ?`,
          ...args, limit, (safePage - 1) * limit
        );
        json({ items, total, page: safePage, limit, pages });
        return;
      }

      if (req.method === 'GET' && path === '/api/state') {
        const isAdmin = user.role === 'Admin';
        const currentToday = today();
        const cutoff = shiftDays(currentToday, -42);

        const [plots, plants, users, cycles, tasks, adjustments, nutrients, entries, messages, invites, paths] = await Promise.all([
          baseDb.all('SELECT plot_id,plot_code,zone,parent_plot_id,occupancy_status,map_slot,map_x,map_y,map_w,map_h,map_revision,removed_at,photo_version,(photo_data IS NOT NULL) AS has_photo FROM plots ORDER BY plot_code'),
          baseDb.all('SELECT * FROM plants ORDER BY crop_name'),
          baseDb.all(`SELECT user_id,full_name,role,active${isAdmin ? ',email' : ''} FROM users WHERE removed_at IS NULL ORDER BY full_name`),
          baseDb.all('SELECT d.*,c.planting_stage FROM cycle_details d JOIN crop_cycles c USING(cycle_id) ORDER BY d.planted_date DESC'),
          baseDb.all(
            `SELECT t.*,p.plot_code,p.zone,u.full_name AS assigned_staff,s.full_name AS substitute_staff,prev.full_name AS covered_for,EXISTS(SELECT 1 FROM coverage_invites i WHERE i.task_id=t.task_id) AS needs_cover FROM maintenance_tasks t JOIN plots p ON t.plot_id=p.plot_id LEFT JOIN users u ON t.assigned_staff_id=u.user_id LEFT JOIN users s ON t.substitute_staff_id=s.user_id LEFT JOIN users prev ON prev.user_id=t.covered_for_id WHERE (? OR t.assigned_staff_id=?) ORDER BY scheduled_date DESC,scheduled_time DESC`,isAdmin,user.user_id
          ),
          baseDb.all(
            'SELECT a.*,u.full_name FROM task_adjustments a JOIN users u ON a.staff_id=u.user_id JOIN maintenance_tasks t ON t.task_id=a.task_id WHERE (? OR t.assigned_staff_id=?) ORDER BY adjustment_id DESC',isAdmin,user.user_id
          ),
          baseDb.all(
            'SELECT n.*,p.plot_code,u.full_name FROM nutrient_logs n JOIN plots p ON n.plot_id=p.plot_id JOIN users u ON n.staff_id=u.user_id ORDER BY application_date DESC,log_id DESC'
          ),
          baseDb.all('SELECT * FROM plot_entries ORDER BY entry_id DESC'),
          baseDb.all('SELECT m.*,u.full_name,r.full_name AS replied_by_name,p.plot_code,t.task_type FROM task_messages m JOIN users u ON m.staff_id=u.user_id LEFT JOIN users r ON m.replied_by=r.user_id JOIN maintenance_tasks t ON m.task_id=t.task_id JOIN plots p ON t.plot_id=p.plot_id WHERE (? OR m.staff_id=?) ORDER BY m.message_id DESC', isAdmin, user.user_id),
          isAdmin ? [] : baseDb.all(`SELECT i.invite_id,i.task_id,i.is_read,t.task_type,t.scheduled_date,t.scheduled_time,p.plot_code
            FROM coverage_invites i JOIN maintenance_tasks t USING(task_id) JOIN plots p USING(plot_id)
            WHERE i.staff_id=? AND t.status='Pending' AND t.scheduled_date>=? ORDER BY i.invite_id DESC`,user.user_id,currentToday),
          baseDb.all('SELECT path_id,x1,y1,x2,y2 FROM map_paths ORDER BY path_id')
        ]);

        json({
          user,
          today: currentToday,
          cutoff,
          plots,
          plants,
          users,
          cycles,
          tasks,
          adjustments,
          nutrients,
          entries,
          messages, invites, paths,
          push_key: process.env.VAPID_PUBLIC_KEY || null
        });
        return;
      }

      if (req.method === 'POST') {
        json(await mutate(path, b, user));
        return;
      }
      fail('Endpoint not found.', 404);
    } catch (error) {
      if (error.code?.startsWith('23')) {
        json(
          {
            error:
              error.code === '23505'
                ? 'This record already exists or the plot is occupied.'
                : 'The record could not be saved. Check the selected values.'
          },
          409
        );
      } else {
        if (!error.status) console.error(error);
        json({ error: error.status ? error.message : 'An unexpected error occurred.' }, error.status || 500);
      }
    }
  };
}

export function createApp(dbPool, options = {}) {
  return http.createServer(createHandler(dbPool, options));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dbPool = getPool();
  const password = await seedDemo(dbPool);
  if (password) {
    console.log(
      `Demo accounts created. Password: ${password}\nAdmin: admin@gmail.com, admin2@gmail.com\nStaff: heavenashley@gmail.com, andreifurton@gmail.com, johntayag@gmail.com`
    );
  }
  const port = Number(process.env.PORT || 3000);
  const server = createApp(dbPool, { secure: process.env.COOKIE_SECURE === 'true' });
  server.listen(port, '127.0.0.1', () => console.log(`BotaniQ is ready at http://localhost:${port}`));
}
