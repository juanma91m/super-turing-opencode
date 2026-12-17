# Playwright en el perfil gestionado

Playwright es opt-in; la instalación base no descarga Chromium ni registra el
MCP. En un perfil compuesto se usa un binding explícito, con pin MCP `0.0.86`,
Playwright Core `1.66.0-alpha-2026-11-18` y Chromium `1255`.
`validateInstalledPlaywright` comprueba el snapshot
administrado sin descargar ni reparar runtimes durante el arranque.
Los archivos anteriores con `0.0.85` sólo se validan con su validador
histórico y su propio snapshot. No se elige esa versión para planes nuevos.

En los perfiles gestionados nuevos se fija también la ruta física y el SHA-256
del Node que ejecuta la composición (22.22.2 o superior). Usá el Node elegido
para esa máquina. Debe seguir disponible, ser ejecutable y no admitir escritura
del grupo ni de otros usuarios. No se copia Node ni se amplía el PATH del
navegador. El preflight y el router verifican el binario, incluso al cambiar de
modo. Si se reemplaza, preparar y verificar un nuevo perfil; no editar el
binding archivado. Para revertir, conservar los binarios de las dos versiones.
Los perfiles anteriores a este pin mantienen su dispatcher original.

Sólo el launcher de un owner con fuentes de proyecto verificadas puede
seleccionar `scripts/owner_playwright.py` del perfil archivado. La selección
es booleana: no acepta comandos, rutas ni flags locales. Conserva el MCP,
los recortes, permisos y pin de Node. No se activa en la base ni para el
lector cross-CLI. Sin selección sigue el dispatcher aislado estándar.

Para mantener un binding existente, el owner puede usar
`node v2/tools/playwright-runtime.mjs plan` y `status`. `prepare --client-closed`
valida y empaqueta un runtime seleccionado; no instala Chromium desde cero.
La desactivación o el retiro requieren el lifecycle explícito del componente.

Si el snapshot local ya fue verificado pero se preparó en un HOME descartable
diferente del de ejecución, revisar `status` y la selección original. Sólo con
autorización explícita, `node v2/tools/playwright-runtime.mjs select-snapshot --confirm`
vincula el hash del manifiesto y de la ruta anterior en un archivo nuevo
`~/.local/state/opencode-stack/install/playwright-0.0.86.json` de modo 0600.
Requiere la carpeta privada del instalador. No cambia el perfil, el archivo
de origen ni los binarios. Nunca sobrescribe otro recibo. Para revertir esa
selección retirar sólo ese archivo; no descartar el runtime de retorno.
La ruta de descarga queda como procedencia, no como HOME del navegador.

## Modos y guardas

- Headless por defecto, visible sólo por pedido explícito. Elegí el modo antes de
  abrir una página: cambiarlo no transfiere la sesión, pestañas ni cookies.
- Los roles permitidos son `master-dev`, `planner`, `dev-test`,
  `frontend-web-developer` y `ui-web-designer`. No se permite ejecutar código de
  navegador arbitrario ni acceder a perfiles personales.
- Los uploads se limitan a archivos autorizados y confinados al proyecto. Los
  artefactos nombrados se escriben por ruta absoluta dentro del output-dir del
  perfil. No usar symlinks, archivos sensibles o destinos externos.
- Clics, formularios y navegación pueden afectar sistemas remotos; que una tool
  figure en el catálogo no autoriza mutaciones. Los tests usan datos sintéticos
  o páginas loopback, sin credenciales ni sitios del operador.

Para diagnóstico, verificá primero el binding y el estado con `opencode mcp list`.
Un fallo de DNS fuera del navegador no se corrige reinstalando el perfil.
