import { Module } from "@nestjs/common";
import { WechatArticleFetcher } from "./wechat/wechat-article-fetcher";
import { WechatBrowserFetcher } from "./wechat/wechat-browser-fetcher";
import { WechatHtmlParser } from "./wechat/wechat-html-parser";

@Module({
  providers: [WechatArticleFetcher, WechatBrowserFetcher, WechatHtmlParser],
  exports: [WechatArticleFetcher],
})
export class FetchersModule {}
