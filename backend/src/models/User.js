'use strict';

const db = require('../db/schema');

/** Database access used by stream authentication. */
class User {
  static async findById(id) {
    if (id == null || id === '') return null;
    const { rows } = await db.query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] || null;
  }
}

module.exports = User;
