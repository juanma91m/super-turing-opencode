# Context7 en Codex, Claude Code y agy

El nombre MCP es `context7`. Los tres registros ejecutan el mismo
`reader.mjs` con Node y el HOME de la instalación. No clonan el runtime, la
política de OpenCode, ni la clave. El lector resuelve el release activo,
verifica el wrapper y la política publicados y reutiliza su runtime local
4.8.0. El wrapper de OpenCode es el único que abre la clave y se la pasa
al proceso Context7, no al cliente ni al lector. Una versión no revisada,
un catálogo distinto o un release incompleto hacen fallar el arranque.

El catálogo sólo permite `resolve-library-id` y `query-docs`; la segunda
operación requiere un ID Context7 válido. Se rechazan argumentos fuera de
esquema, consultas demasiado largas y datos marcados `<private>`. La
herramienta **sólo admite documentación pública**: el filtro no detecta
todos los secretos ni sustituye no enviarlos. No se reenvían metadatos
del turno del cliente al runtime.

Preparar dependencias con `npm ci --ignore-scripts` antes de registrar el
lector. No se descarga software durante su arranque. Validar:

```bash
node --test test/reader.test.mjs
CONTEXT7_PUBLIC_SMOKE=1 node --test test/reader.test.mjs
```

El segundo comando consulta el backend real sólo por documentación pública,
sin inferencia. Ante cuota agotada o indisponibilidad, seguir
[operación de Context7](../OPERATIONS.md); no reinstalar ni copiar credenciales.
Para revertir, retirar o restaurar sólo el registro `context7` de cada cliente.
