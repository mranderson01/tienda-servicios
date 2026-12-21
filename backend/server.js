const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");

const { S3Client, PutObjectCommand, HeadBucketCommand, CreateBucketCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
const { DynamoDBClient, CreateTableCommand, DescribeTableCommand } = require("@aws-sdk/client-dynamodb");
const { unmarshall } = require("@aws-sdk/util-dynamodb");
const { DynamoDBDocumentClient, PutCommand, GetCommand, ScanCommand, QueryCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const app = express();
app.use(express.json({ limit: "25mb" }));
app.use(express.urlencoded({ extended: true, limit: "25mb" }));
app.use(express.json());
app.use(cors());

// -------------------------------------------------------------
// ☁️ Configuración común para LocalStack / AWS
// -------------------------------------------------------------
const awsConfig = {
  region: process.env.AWS_REGION || "eu-north-1",
};

// Clientes AWS SDK v3
const s3Client = new S3Client(awsConfig);
const secretsClient = new SecretsManagerClient(awsConfig);
const dynamoClient = new DynamoDBClient(awsConfig);
const docClient = DynamoDBDocumentClient.from(dynamoClient);


// -------------------------------------------------------------
// 🔒 Obtener secretos y configuración desde AWS Secrets Manager
// -------------------------------------------------------------
let JWT_SECRET = process.env.JWT_SECRET;
let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
let BASIC_PASSWORD = process.env.BASIC_PASSWORD;

// -------------------------------------------------------------
// 🔒 Obtener secretos y configuración desde AWS Secrets Manager
// -------------------------------------------------------------
async function loadSecretsFromCloud() {
  try {
    if (!process.env.AWS_SECRET_ID) return null;
    const command = new GetSecretValueCommand({
      SecretId: process.env.AWS_SECRET_ID
    });
    const response = await secretsClient.send(command);
    if (response.SecretString) {
      const secrets = JSON.parse(response.SecretString);
      if (secrets.jwt_secret) JWT_SECRET = secrets.jwt_secret;
      if (secrets.admin_password) ADMIN_PASSWORD = secrets.admin_password;
      if (secrets.basic_password) BASIC_PASSWORD = secrets.basic_password;
      console.log("✔ Secretos cargados exitosamente desde AWS Secrets Manager.");
      return secrets;
    }
  } catch (error) {
    console.log("⚠️ No se pudieron cargar los secretos de Secrets Manager (usando valores locales/env):", error.message);
  }
  return null;
}

// -------------------------------------------------------------
// 🌱 Inicialización y Seeders en DynamoDB (NoSQL)
// -------------------------------------------------------------

async function ensureBucketExists() {
  const bucketName = process.env.S3_BUCKET_NAME;
  const region = process.env.AWS_REGION || "eu-north-1";

  if (!bucketName) {
    console.log("⚠️ S3_BUCKET_NAME no está definido en el entorno; se omite verificación de bucket.");
    return;
  }

  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: bucketName }));
    console.log(`✔ Bucket S3 "${bucketName}" verificado.`);
  } catch (err) {
    const status = err.$metadata?.httpStatusCode;
    const isNotFound =
      err.name === "NotFound" ||
      err.name === "NoSuchBucket" ||
      status === 404;

    if (isNotFound) {
      try {
        const input = { Bucket: bucketName };
        if (region !== "us-east-1") {
          input.CreateBucketConfiguration = { LocationConstraint: region };
        }
        await s3Client.send(new CreateBucketCommand(input));
        console.log(`✔ Bucket S3 "${bucketName}" creado en ${region}.`);
      } catch (createErr) {
        console.error(`❌ Error al crear el bucket S3 "${bucketName}":`, createErr);
      }
    } else {
      console.error(`❌ Error al comprobar el bucket S3 "${bucketName}":`, err);
    }
  }
}



async function ensureUsersTable() {
  const tableName = "Users";
  try {
    await dynamoClient.send(new DescribeTableCommand({ TableName: tableName }));
  } catch (err) {
    if (err.name === "ResourceNotFoundException") {
      await dynamoClient.send(new CreateTableCommand({
        TableName: tableName,
        AttributeDefinitions: [{ AttributeName: "email", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "email", KeyType: "HASH" }],
        BillingMode: "PAY_PER_REQUEST",
      }));
      console.log(`Tabla ${tableName} creada en DynamoDB.`);
    } else {
      throw err;
    }
  }
}

async function ensureServicesTable(dynamoClient) {
  try {
    await dynamoClient.send(new DescribeTableCommand({ TableName: "Services" }));
  } catch (err) {
    if (err.name === "ResourceNotFoundException" || err.$metadata?.httpStatusCode === 400) {
      await dynamoClient.send(new CreateTableCommand({
        TableName: "Services",
        AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
        BillingMode: "PAY_PER_REQUEST"
      }));
      console.log("✔ Tabla Services creada en DynamoDB.");
    } else {
      throw err;
    }
  }
}

async function ensureInformesSeguridadTable(dynamoClient) {
  try {
    await dynamoClient.send(new DescribeTableCommand({ TableName: "InformesSeguridad" }));
  } catch (err) {
    if (err.name === "ResourceNotFoundException" || err.$metadata?.httpStatusCode === 400) {
      await dynamoClient.send(new CreateTableCommand({
        TableName: "InformesSeguridad",
        AttributeDefinitions: [
          { AttributeName: "userId", AttributeType: "S" },
          { AttributeName: "reportId", AttributeType: "S" }
        ],
        KeySchema: [
          { AttributeName: "userId", KeyType: "HASH" },
          { AttributeName: "reportId", KeyType: "RANGE" }
        ],
        BillingMode: "PAY_PER_REQUEST"
      }));
      console.log("✔ Tabla InformesSeguridad creada en DynamoDB.");
    } else {
      throw err;
    }
  }
}

async function ensureSolicitudesTable(dynamoClient) {
  try {
    await dynamoClient.send(new DescribeTableCommand({ TableName: "SolicitudesServicios" }));
  } catch (err) {
    if (err.name === "ResourceNotFoundException" || err.$metadata?.httpStatusCode === 400) {
      await dynamoClient.send(new CreateTableCommand({
        TableName: "SolicitudesServicios",
        AttributeDefinitions: [{ AttributeName: "requestId", AttributeType: "S" }],
        KeySchema: [{ AttributeName: "requestId", KeyType: "HASH" }],
        BillingMode: "PAY_PER_REQUEST"
      }));
      console.log("✔ Tabla SolicitudesServicios creada en DynamoDB.");
    } else {
      throw err;
    }
  }
}

async function initNoSQLData() {

  try {
    console.log("⏳ Verificando e inicializando datos en DynamoDB...");

    // Dentro de tu bloque try antes del ScanCommand:

    await ensureUsersTable();
    await ensureServicesTable(dynamoClient);
    await ensureInformesSeguridadTable(dynamoClient);
    await ensureSolicitudesTable(dynamoClient);

    // 1. Seeders: Catálogo de Servicios Iniciales
    const servicesScan = await docClient.send(new ScanCommand({ TableName: "Services" }));
    if (!servicesScan.Items || servicesScan.Items.length === 0) {
      console.log("⏳ Poblando catálogo inicial de servicios en DynamoDB...");
      const initialServices = [
        { id: "srv-1", title: "Auditoría Web & APIs (OWASP)", description: "Evaluación de vulnerabilidades OWASP Top 10 en aplicaciones web y APIs RESTful.", price: 499.99, duration: "5 días" },
        { id: "srv-2", title: "Pentesting de Red e Infraestructura", description: "Análisis de seguridad en redes internas, externas y configuraciones de cortafuegos.", price: 850.00, duration: "7 días" },
        { id: "srv-3", title: "Auditoría de Seguridad Cloud en AWS", description: "Revisión de configuraciones en AWS IAM, S3 Buckets, Security Groups y VPC.", price: 1200.00, duration: "10 días" },
        { id: "srv-4", title: "Hacking Ético & Red Teaming", description: "Simulación de ciberataques avanzados para medir la capacidad de respuesta de la empresa.", price: 1500.00, duration: "14 días" }
      ];

      for (const service of initialServices) {
        await docClient.send(new PutCommand({
          TableName: "Services",
          Item: service
        }));
      }
      console.log("✔ Catálogo de servicios cargado en DynamoDB.");
    }

    // 2. Seeder: Usuario Administrador por Defecto
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPass = ADMIN_PASSWORD;
    const adminName = process.env.ADMIN_NAME;
    const adminLastName = process.env.ADMIN_LAST_NAME;
    const adminPhone = process.env.ADMIN_PHONE;

    const adminCheck = await docClient.send(new GetCommand({
      TableName: "Users",
      Key: { email: adminEmail }
    }));

    if (adminEmail && adminPass && !adminCheck.Item) {
      const hashedPassword = await bcrypt.hash(adminPass, 10);
      await docClient.send(new PutCommand({
        TableName: "Users",
        Item: {
          email: adminEmail,
          name: adminName,
          last_name: adminLastName,
          phone: adminPhone,
          password: hashedPassword,
          roles: [process.env.ROLE_ADMIN_NAME || "admin"],
          created_at: new Date().toISOString()
        }
      }));
      console.log(`🔒 Seeder: Usuario Administrador (${adminEmail}) creado en DynamoDB.`);
    }

    // 3. Seeder: Usuario Básico por Defecto
    const basicEmail = process.env.BASIC_EMAIL;
    const basicPass = BASIC_PASSWORD;
    const basicName = process.env.BASIC_NAME;
    const basicLastName = process.env.BASIC_LAST_NAME;
    const basicPhone = process.env.BASIC_PHONE;

    const basicCheck = await docClient.send(new GetCommand({
      TableName: "Users",
      Key: { email: basicEmail }
    }));

    if (basicEmail && basicPass && !basicCheck.Item) {
      const hashedPassword = await bcrypt.hash(basicPass, 10);
      await docClient.send(new PutCommand({
        TableName: "Users",
        Item: {
          email: basicEmail,
          name: basicName,
          last_name: basicLastName,
          phone: basicPhone,
          password: hashedPassword,
          roles: [process.env.ROLE_BASIC_NAME || "basic"],
          created_at: new Date().toISOString()
        }
      }));
      console.log(`👤 Seeder: Usuario Básico (${basicEmail}) creado en DynamoDB.`);
    }
  } catch (error) {
    console.error("❌ Error al inicializar datos en DynamoDB:", error);
  }
}
// -------------------------------------------------------------
// 🛡️ Middlewares de Seguridad y Autenticación
// -------------------------------------------------------------
function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];
  if (!token) return res.status(401).json({ error: "Acceso denegado: Token requerido" });

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) return res.status(403).json({ error: "Token inválido o expirado" });
    req.user = user; // Contiene email y roles
    next();
  });
}


// 1. Rutas de la API primero
app.get("/api/health", (req, res) => {
  res.json({ ok: true });
});

// -------------------------------------------------------------
// 🌐 Endpoints de la API
// -------------------------------------------------------------

// 1. Registro de Usuarios (NoSQL)
app.post("/api/v1/register", async (req, res) => {
  const { email, password, name, last_name, phone } = req.body;

  if (!email || !password) {
    return res.status(400).json({ status: "error", message: "Email y contraseña requeridos." });
  }

  try {
    const existing = await docClient.send(new GetCommand({
      TableName: "Users",
      Key: { email }
    }));

    if (existing.Item) {
      return res.status(400).json({ status: "error", message: "El correo ya está registrado." });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await docClient.send(new PutCommand({
      TableName: "Users",
      Item: {
        email,
        name: name || "Cliente",
        last_name: last_name || "",
        phone: phone || "",
        password: hashedPassword,
        roles: ["basic"],
        created_at: new Date().toISOString()
      }
    }));

    res.status(201).json({
      status: "success",
      message: "Usuario registrado correctamente en DynamoDB",
      email
    });
  } catch (error) {
    console.error("Error interno en /register:", error);
    res.status(500).json({ status: "error", message: "Error interno del servidor." });
  }
});

// 2. Login con Verificación de Roles Embebidos
app.post("/api/v1/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const result = await docClient.send(new GetCommand({
      TableName: "Users",
      Key: { email }
    }));

    if (!result.Item) {
      return res.status(401).json({ error: "Credenciales incorrectas" });
    }

    const user = result.Item;
    const validPass = await bcrypt.compare(password, user.password);
    if (!validPass) {
      return res.status(401).json({ error: "Credenciales incorrectas" });
    }

    const token = jwt.sign(
      { email: user.email, name: user.name, roles: user.roles },
      JWT_SECRET,
      { expiresIn: "8h" }
    );

    res.json({ token, user: { email: user.email, name: user.name, roles: user.roles } });
  } catch (err) {
    console.error("Error en login:", err);
    res.status(500).json({ error: "Error en inicio de sesión" });
  }
});

// 3. Obtener Catálogo de Servicios desde DynamoDB
app.get("/api/v1/services", async (req, res) => {
  try {
    const data = await docClient.send(new ScanCommand({ TableName: "Services" }));
    // Mapeamos para mantener compatibilidad con el frontend
    const services = data.Items.map(item => ({
      id: item.id,
      name: item.title,
      description: item.description,
      price: item.price,
      time: item.duration
    }));

    res.json({
      status: "success",
      data: services
    });
  } catch (error) {
    console.error("Error al obtener servicios de DynamoDB:", error);
    res.status(500).json({ status: "error", message: "Error al consultar los servicios" });
  }
});

// 4. Subir Informe de Auditoría a S3 de LocalStack y registrar metadatos en DynamoDB
// 4. Subir Informe de Auditoría a S3 y registrar metadatos en DynamoDB
app.post("/api/v1/upload-report", authenticateToken, async (req, res) => {
  const { fileName, fileBase64, fileContent, reportId, targetEmail, contentType } = req.body;

  if (!fileName || (!fileBase64 && !fileContent) || !reportId) {
    return res.status(400).json({
      error: "Faltan datos: fileName, archivo/fileContent y reportId son requeridos."
    });
  }

  const bucketName = process.env.S3_BUCKET_NAME;
  const ownerEmail = String(targetEmail || req.user.email || "").trim().toLowerCase();
  const cleanReportId = String(reportId).trim();
  const s3Key = `informes/${ownerEmail}/${cleanReportId}-${fileName}`;
  const bodyData = fileBase64 ? Buffer.from(fileBase64, "base64") : fileContent;
  const finalContentType = fileBase64 ? (contentType || "application/pdf") : "text/plain";

  const item = {
    userId: ownerEmail,
    reportId: cleanReportId,
    userEmail: ownerEmail,
    fileName,
    s3Key,
    contentType: finalContentType,
    uploadedAt: new Date().toISOString()
  };

  try {
    // 1. Reserva atómica en DynamoDB: comprueba que no exista y guarda en una sola operación
    await docClient.send(new PutCommand({
      TableName: "InformesSeguridad",
      Item: item,
      ConditionExpression: "attribute_not_exists(reportId)"
    }));
  } catch (error) {
    if (error.name === "ConditionalCheckFailedException") {
      return res.status(409).json({
        error: "Ya existe un informe con ese reportId."
      });
    }
    console.error("Error al registrar metadatos en DynamoDB:", error);
    return res.status(500).json({ error: "Error interno al registrar el informe" });
  }

  try {
    // 2. Subida a S3 con la misma ruta guardada en s3Key
    await s3Client.send(new PutObjectCommand({
      Bucket: bucketName,
      Key: s3Key,
      Body: bodyData,
      ContentType: finalContentType
    }));

    return res.json({
      status: "success",
      message: "Informe registrado en DynamoDB y subido correctamente a S3",
      reportId: cleanReportId,
      s3Key
    });
  } catch (error) {
    // 3. Compensación: si falla S3, revertimos el registro de DynamoDB
    try {
      await docClient.send(new DeleteCommand({
        TableName: "InformesSeguridad",
        Key: {
          userId: ownerEmail,
          reportId: cleanReportId
        }
      }));
    } catch (rollbackError) {
      console.error("Error al revertir ítem en DynamoDB tras fallo en S3:", rollbackError);
    }

    console.error("Error al subir archivo a S3:", error);
    return res.status(500).json({ error: "Error interno al subir el informe a S3" });
  }
});


// Crear solicitud de servicio (usuario basic o autenticado)

const crypto = require("crypto");

app.post("/api/v1/service-requests", authenticateToken, async (req, res) => {
  try {
    const { serviceId, serviceTitle, price, notes } = req.body;
    if (!serviceId && !serviceTitle) {
      return res.status(400).json({ error: "Faltan datos del servicio solicitado." });
    }

    const requestId = `req-${crypto.randomUUID().slice(0, 8)}`;
    const newRequest = {
      requestId,
      userEmail: req.user.email,
      userRole: req.user.role || req.user.rol || "basic",
      serviceId: serviceId || "",
      serviceTitle: serviceTitle || "Servicio de Auditoría",
      price: price ?? null,
      notes: notes || "",
      status: "Pendiente",
      createdAt: new Date().toISOString()
    };

    await docClient.send(new PutCommand({
      TableName: "SolicitudesServicios",
      Item: newRequest
    }));

    res.status(201).json({
      status: "success",
      request: newRequest
    });
  } catch (error) {
    console.error("Error al registrar solicitud de servicio:", error);
    res.status(500).json({ error: "Error interno al guardar la solicitud de servicio" });
  }
});

// Listar solicitudes de servicios (admin ve todas; basic ve las suyas)
app.get("/api/v1/service-requests", authenticateToken, async (req, res) => {
  try {
    const rawRole = Array.isArray(req.user.roles) ? req.user.roles[0] : (req.user.roles || req.user.role || req.user.rol || "");
    const role = String(rawRole).toLowerCase();

    const scanResult = await docClient.send(new ScanCommand({
      TableName: "SolicitudesServicios"
    }));

    const allItems = scanResult.Items || [];

    const items = role === "admin"
      ? allItems
      : allItems.filter((item) => item.userEmail === req.user.email);

    items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({ requests: items });
  } catch (error) {
    console.error("Error al obtener solicitudes de servicios:", error);
    res.status(500).json({ error: "Error al consultar solicitudes de servicios" });
  }
});


// Obtener informes de seguridad (todos si es admin sin userId, o filtrados por userId)
app.get("/api/v1/reports", authenticateToken, async (req, res) => {
  try {
    const rawUserId = String(req.query.userId || req.query.email || "").trim().toLowerCase();
    const requesterEmail = String(req.user.email || "").trim().toLowerCase();

    const adminRoleName = String(process.env.ROLE_ADMIN_NAME || "admin").trim().toLowerCase();
    const userRoles = Array.isArray(req.user.roles)
      ? req.user.roles
      : (req.user.roles ? [req.user.roles] : (req.user.role ? [req.user.role] : []));
    const normalizedRoles = userRoles.map(r => String(r).trim().toLowerCase());
    const isAdmin = normalizedRoles.includes(adminRoleName);

    const wantsAllReports = !rawUserId || rawUserId === "all" || rawUserId === "*";

    if (wantsAllReports && !isAdmin) {
      return res.status(400).json({ error: "El parámetro userId es requerido." });
    }

    const targetEmail = wantsAllReports ? null : rawUserId;

    if (!isAdmin && targetEmail !== requesterEmail) {
      return res.status(403).json({ error: "No tienes permiso para ver los informes de otro usuario." });
    }

    let reports = [];

    if (isAdmin && wantsAllReports) {
      const scanResult = await docClient.send(new ScanCommand({
        TableName: "InformesSeguridad"
      }));
      reports = scanResult.Items || [];
      reports.sort((a, b) => String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || "")));
    } else {
      const result = await docClient.send(new QueryCommand({
        TableName: "InformesSeguridad",
        KeyConditionExpression: "userId = :uid",
        ExpressionAttributeValues: {
          ":uid": targetEmail
        },
        ScanIndexForward: false
      }));
      reports = result.Items || [];
    }

    return res.json({
      status: "success",
      scope: isAdmin && wantsAllReports ? "all" : "user",
      userId: targetEmail,
      count: reports.length,
      reports
    });
  } catch (error) {
    console.error("Error al consultar informes en DynamoDB:", error);
    return res.status(500).json({ error: "Error interno al obtener los informes de seguridad" });
  }
});

async function getReportFromDynamo(reportId, userId) {
  const tableName = process.env.REPORTS_TABLE || "InformesSeguridad";

  if (userId) {
    const result = await docClient.send(
      new GetCommand({
        TableName: tableName,
        Key: { userId, reportId }
      })
    );
    if (result.Item) return result.Item;
  }

  const scan = await docClient.send(
    new ScanCommand({
      TableName: tableName,
      FilterExpression: "reportId = :rid",
      ExpressionAttributeValues: { ":rid": reportId }
    })
  );
  return scan.Items?.[0] || null;
}



app.get("/api/v1/reports/:reportId/url", async (req, res) => {
  try {
    const { reportId } = req.params;
    const requesterEmail = (req.header("x-user-email") || req.query.userId || "").trim();
    const isAdmin = req.header("x-user-role") === "admin";

    const item = await getReportFromDynamo(reportId, requesterEmail || null);
    if (!item || !item.s3Key) {
      return res.status(404).json({ error: "Informe o s3Key no encontrado" });
    }

    if (!isAdmin && requesterEmail && item.userId && item.userId !== requesterEmail) {
      return res.status(403).json({ error: "No autorizado para ver este informe" });
    }

    const command = new GetObjectCommand({
      Bucket: process.env.S3_BUCKET_NAME || "tienda-servicios-assets-g04-2026",
      Key: item.s3Key
    });

    const downloadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 });
    return res.json({
      reportId: item.reportId,
      userId: item.userId,
      s3Key: item.s3Key,
      downloadUrl
    });
  } catch (err) {
    console.error("Error generando URL prefirmada:", err);
    return res.status(500).json({ error: "No se pudo generar la URL del informe" });
  }
});

// 2. Archivos estáticos del frontend
// Cambia "public" por "frontend", "dist" o quita el segmento si están en la raíz de /app
const staticDir = path.join(__dirname, "public");
app.use(express.static(staticDir));


// 3. Fallback para rutas de frontend (evitando rutas /api)
app.get(/^(?!\/api).*/, (req, res) => {
  res.sendFile(path.join(staticDir, "index.html"));
});

// -------------------------------------------------------------
// 🚀 Arranque del Servidor
// -------------------------------------------------------------
const PORT = process.env.PORT;

app.listen(PORT, async () => {
  console.log(`🚀 API corriendo en puerto ${PORT}`);
  await loadSecretsFromCloud();
  await ensureBucketExists();
  await initNoSQLData();
});