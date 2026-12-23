import { Module } from "@nestjs/common";

/**
 * `adapter-runtime` 的根模块。
 *
 * 分层约束（工程规范 §2）：接口层只做路由与鉴权，用例在应用层，
 * 领域规则在 domain 层（纯 TS），外部客户端在 infrastructure 层。
 */
@Module({
  imports: [],
  controllers: [],
  providers: [],
})
export class AppModule {}
