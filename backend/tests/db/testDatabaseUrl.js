// La guarda de la suite contra Postgres real: solo corre contra una base cuyo nombre
// termina en `_test`, porque el globalSetup la borra entera (db push --force-reset).
// Así es imposible apuntarla por error a la base de desarrollo o a producción.
function testDatabaseUrl(env = process.env) {
  const url = env.TEST_DATABASE_URL
  if (!url) throw new Error('Falta TEST_DATABASE_URL (ej. postgresql://localhost:5432/team_tracker_test). Ver tests/db/README.md.')
  let name
  try { name = new URL(url).pathname.replace(/^\//, '') } catch { throw new Error('TEST_DATABASE_URL no es una URL válida') }
  if (!/_test$/.test(name)) throw new Error(`La base de TEST_DATABASE_URL se llama "${name}": tiene que terminar en "_test" (se borra entera).`)
  return url
}
module.exports = { testDatabaseUrl }
