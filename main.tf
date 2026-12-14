terraform {
  required_version = ">= 1.0.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

# Configuración del proveedor AWS alineada con .env para apuntar a Floci
provider "aws" {
  region                      = "us-east-1"
  access_key                  = "mock_access_key"
  secret_key                  = "mock_secret_key"

  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  s3_use_path_style           = true

  endpoints {
    s3             = "http://localhost:4566"
    secretsmanager = "http://localhost:4566"
    dynamodb       = "http://localhost:4566"
  }
}

# 1. Recurso: Bucket S3 para almacenar archivos o medios de la tienda
resource "aws_s3_bucket" "tienda_assets" {
  bucket        = "tienda-servicios-assets"
  force_destroy = true
}

# 2. Recurso: Secreto en AWS Secrets Manager con jwt_secret incluido
resource "aws_secretsmanager_secret" "db_credentials" {
  name        = "tienda/db_credentials"
  description = "Credenciales y jwt_secret para tienda-servicios en Floci"
}

resource "aws_secretsmanager_secret_version" "db_credentials_val" {
  secret_id = aws_secretsmanager_secret.db_credentials.id
  secret_string = jsonencode({
    jwt_secret = "SuperSecretJWTKey_2026!"
    username   = "pentest_user"
    password   = "RootUltraSecurePass_2026!"
    database   = "pentest_store"
  })
}

# 3. Recurso: Tabla DynamoDB para Usuarios
resource "aws_dynamodb_table" "users" {
  name         = "Users"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "email"

  attribute {
    name = "email"
    type = "S"
  }
}

# 4. Recurso: Tabla DynamoDB para el Catálogo de Servicios
resource "aws_dynamodb_table" "services" {
  name         = "Services"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}

# 5. Recurso: Tabla DynamoDB para Informes de Seguridad
resource "aws_dynamodb_table" "informes" {
  name         = "InformesSeguridad"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "reportId"

  attribute {
    name = "reportId"
    type = "S"
  }
}

output "s3_bucket_name" {
  value       = aws_s3_bucket.tienda_assets.bucket
  description = "Nombre del bucket S3 creado en Floci"
}

output "secret_arn" {
  value       = aws_secretsmanager_secret.db_credentials.arn
  description = "ARN del secreto creado en Secrets Manager"
} 