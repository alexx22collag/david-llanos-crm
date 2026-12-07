# DLTraining en Cloudflare

El Worker sirve la PWA de `dist/`, usa D1 para el estado y las cuentas, y R2 para los MP4 privados. El modo Node/SQLite del repositorio sigue disponible para desarrollo. El Worker inicia sesión por correo y contraseña. El administrador puede generar una contraseña temporal de siete días desde la ficha del cliente. El cliente debe cambiarla antes de acceder a su ficha.

## Probar en este equipo

1. Desde la raíz del proyecto, ejecuta `npm test` y `npm run build`.
2. Genera una contraseña inicial aleatoria y su hash desde una terminal privada. Guarda la contraseña en tu gestor de contraseñas.

   ```powershell
   node --input-type=module -e "import { randomToken, hashPassword } from './auth.mjs'; const password = randomToken(); console.log(password); console.log(await hashPassword(password));"
   ```

3. Crea un archivo local `.dev.vars`, ignorado por Git, con este contenido. Sustituye el valor de ejemplo por el hash de la segunda línea. Usa comillas simples para conservar los signos de dólar.

   ```dotenv
   CRM_ORIGIN=http://127.0.0.1:8787
   CRM_ADMIN_EMAIL=admin@example.com
   CRM_ADMIN_PASSWORD_HASH='pega_el_hash_aqui'
   ```

4. Aplica la migración al emulador local y arranca el Worker. El UUID de ejemplo permite las pruebas locales.

   ```powershell
   npx wrangler d1 migrations apply DB --local
   npx wrangler dev --ip 127.0.0.1 --port 8787
   ```

5. Abre la URL local que muestra Wrangler. Entra con el correo y la contraseña del paso 2, crea dos fichas ficticias y habilita su acceso. Genera sus contraseñas temporales y ábrelas en ventanas privadas distintas. Comprueba que cada cliente debe cambiar la contraseña, solo ve su ficha y puede guardar una serie con RPE y RIR. Recarga para comprobar la persistencia.
6. En el panel del entrenador abre **Recursos → Añadir recurso**, elige **Vídeo de técnica** y sube un MP4 de hasta 25 MiB. Comprueba que se reproduce con una sesión de cliente y que el enlace directo devuelve 401 al abrirlo sin sesión.

## Preparar el primer despliegue cuando se autorice

- Sustituir en `wrangler.jsonc` el UUID de ejemplo por el **Database ID** de `dltraining-db`. El nombre del Worker debe coincidir con el del panel. Si el bucket existente se creó sin jurisdicción, quitar `jurisdiction` de la configuración R2.
- En **Workers & Pages → dl-training → Settings → Variables and Secrets**, configurar `CRM_ADMIN_EMAIL` y, si queréis personalizar el saludo inicial, `CRM_ADMIN_NAME` (por defecto, David). El administrador puede editar nombre y apellidos desde su menú de cuenta. Añadir `CRM_ADMIN_PASSWORD_HASH` como **Secret**. Configurar también `CRM_ORIGIN` con el origen HTTPS exacto del Worker, sin barra final. Al cambiar al dominio definitivo, actualizar el origen.
- Aplicar las migraciones a D1 remoto antes de activar la versión del Worker. Si el proyecto ya está conectado a GitHub, comprobar la rama de producción y la configuración de despliegue automático antes de subir cambios.
- Repetir las pruebas de acceso, revocación y vídeo en el Worker alojado con datos ficticios. Medir el tiempo de CPU de los flujos de contraseña con el plan del Worker elegido.

El administrador puede cambiar la contraseña desde su menú de cuenta, confirmando la actual. D1 guarda el nuevo hash y las otras sesiones se cierran. El secreto del Worker sirve para el acceso inicial hasta el primer cambio. La primera prueba comienza con una D1 vacía. La importación de Excel requiere revisar primero un fichero de muestra.

## Preview conectado a Cloudflare

El Preview llamado prueba tiene su propia D1 (dltraining-db-preview) y su propio bucket privado R2 Standard (dltraining-videos-preview). El bloque previews de Wrangler mantiene estos recursos separados de la configuración principal. El esquema inicial se aplicó en la consola de D1 para pruebas.

- URL: https://prueba-dl-training.alex22collagdev.workers.dev
- La contraseña del administrador de pruebas se guarda en el archivo local ignorado por Git .local/cloudflare-preview-admin.txt. El Worker solo recibe su hash como secreto.
- Para actualizar el mismo Preview desde una sesión de Wrangler autorizada, utiliza el mismo nombre (prueba) y conserva el origen y los secretos del Preview.

## Historial y retención de citas

Aplica `0002_training_history.sql` antes de desplegar esta versión en cada entorno. La migración mueve las semanas archivadas que ya existen a D1 y conserva el orden. Para el Preview usa su propia base `dltraining-db-preview`.

El panel carga el historial por cliente al pulsar **Ver historial**. Al elegir una semana, pide su detalle. La agenda conserva cada cita hasta que se cumplen 60 días naturales desde su fecha, en horario de Madrid. El Worker elimina las citas vencidas al consultar la sesión o guardar cambios. El despliegue principal también configura una limpieza diaria a las 03:15 UTC.
