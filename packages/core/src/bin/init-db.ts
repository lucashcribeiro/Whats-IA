import { config } from "../config.ts";
import { getSettings, openZeloDb } from "../store.ts";

const db = openZeloDb();
const settings = getSettings(db);

console.log(`zelo.db pronto em ${config.zeloDbPath}\n`);
console.log("Configuração atual:");
console.log(`  kill switch .......... ${settings.killSwitch ? "LIGADO" : "desligado"}`);
console.log(`  envio habilitado ..... ${settings.sendingEnabled ? "SIM" : "não"}`);
console.log(`  modo padrão (1:1) .... ${settings.defaultMode}`);
console.log(`  grupos ............... ${settings.groupsEnabled ? "auto" : "off"}`);
console.log(`  delay de envio ....... ${settings.sendDelaySeconds}s`);
console.log(
  "\nNada será enviado enquanto 'envio habilitado' estiver em não.\n" +
    "Isso é intencional nas fases 1 e 2.",
);

db.close();
