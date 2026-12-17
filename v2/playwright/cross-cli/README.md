# Playwright aislado en Codex, Claude Code y agy

El registro `playwright` usa el mismo runtime gestionado de Core
(`@playwright/mcp` 0.0.86 y su Chromium aprobado; 0.0.85 sólo si el archivo
activo todavía lo fija, sin fallback entre versiones), sin `npx`, descargas,
perfiles de navegador personales ni sesiones de OpenCode compartidas.
Resuelve el release activo y verifica los pins del dispatcher, su binding y
las guardas. Si falta un archivo o hay drift, no inicia otro runtime.

## Alcance del piloto

- Sólo inspección headless: `browser_navigate`, `browser_snapshot`,
  `browser_take_screenshot` (imagen inline) y `browser_close`.
- No incluye modo visible, interacción con formularios, uploads, exportación
  a archivo, ejecución de código, acceso a perfiles o CDP. Es un catálogo
  menor que el de OpenCode, no una réplica de sus permisos por rol.
- Cada conexión tiene un browser temporal aislado y descartable. Bubblewrap
  limita la vista de archivos al runtime, dependencias de sistema y espacio
  temporal. Si el perfil fija Node fuera de `/usr`, se verifica su hash y
  se monta únicamente el ejecutable en modo lectura, no su directorio.
  No monta el repo, el HOME real ni perfiles de clientes.
- Sólo se admiten URLs explícitas HTTP(S) sin usuario ni contraseña. El
  navegador puede hacer requests y seguir redirecciones en la red disponible
  de la máquina: **esto no es una ACL de red**. Inspeccionar sólo destinos
  autorizados, no endpoints sensibles ni URLs que provoquen mutaciones.

Instalar dependencias por adelantado con `npm ci --ignore-scripts`. Cada
adaptador registra Node con argumentos `[ruta/a/reader.mjs, home]`.
Para revertir, retirar o restaurar únicamente `playwright` del cliente.

Prueba local, sin proveedor ni tráfico externo:

```bash
bwrap --unshare-net --die-with-parent --ro-bind / / --dev /dev --proc /proc \
  --setenv PLAYWRIGHT_LOCAL_SMOKE 1 -- "$(command -v node)" --test test/reader.test.mjs
```

La prueba carga una página loopback, verifica snapshot e imagen, y confirma
que una segunda conexión no recibe las cookies de la primera.
