import { Op, Sequelize } from "sequelize";

// Căutare literală în titlu, fără diferență între litere mari și mici. Folosim instr (ca în seminarul 6):
// spre deosebire de LIKE, caracterele % și _ din textul căutat nu devin wildcard-uri.
export function titleContains(column, text) {
  return Sequelize.where(
    Sequelize.fn("instr", Sequelize.fn("lower", Sequelize.col(column)), text.toLowerCase()),
    { [Op.gt]: 0 },
  );
}
