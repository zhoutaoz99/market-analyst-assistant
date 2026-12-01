import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { AppModule } from "./app.module";

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { cors: false });
  app.enableCors({
    origin: (process.env.CORS_ORIGIN ?? "http://localhost:3000").split(","),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidUnknownValues: false }),
  );
  app.setGlobalPrefix("v1", { exclude: ["health"] });
  const server = await app.listen(
    Number(process.env.API_PORT ?? 3001),
    process.env.API_HOST ?? "0.0.0.0",
  );
  const runTimeoutMs = Math.max(Number(process.env.AGENT_RUN_TIMEOUT_MS ?? 3_600_000), 300_000);
  server.requestTimeout = runTimeoutMs + 60_000;
  server.headersTimeout = 60_000;
}

void bootstrap();
