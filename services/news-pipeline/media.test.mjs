import { describe, expect, it } from "vitest";
import { parseJsonUpstream, parseRss } from "./build.mjs";

const source = { name: "测试源", lang: "en", weight: 2 };

describe("news media extraction", () => {
  it("reads YouTube thumbnails, video links and media descriptions", () => {
    const xml = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
        <entry>
          <title>Introducing GPT-5</title>
          <link rel="alternate" href="https://www.youtube.com/watch?v=abc123"/>
          <published>2026-12-07T10:00:00Z</published>
          <media:group>
            <media:thumbnail url="https://i.ytimg.com/vi/abc123/hqdefault.jpg" width="480" height="360"/>
            <media:description>A new model release demo.</media:description>
          </media:group>
        </entry>
      </feed>`;
    const [item] = parseRss(xml, source);
    expect(item.image).toBe("https://i.ytimg.com/vi/abc123/hqdefault.jpg");
    expect(item.video).toBe("https://www.youtube.com/watch?v=abc123");
    expect(item.summary).toBe("A new model release demo.");
  });

  it("reads RSS images and video enclosures", () => {
    const xml = `<?xml version="1.0"?>
      <rss><channel><item>
        <title>Robot demo</title>
        <link>https://example.com/robot</link>
        <description><![CDATA[<p>Watch it move.</p><img data-src="/images/robot.jpg"/>]]></description>
        <enclosure url="https://cdn.example.com/robot.mp4" type="video/mp4"/>
        <pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate>
      </item></channel></rss>`;
    const [item] = parseRss(xml, source);
    expect(item.image).toBe("https://example.com/images/robot.jpg");
    expect(item.video).toBe("https://cdn.example.com/robot.mp4");
  });

  it("reads media fields from JSON upstream items", () => {
    const json = JSON.stringify({
      items: [
        {
          title: "AI film",
          url: "https://example.com/film",
          image_url: "/cover.jpg",
          video_url: "https://cdn.example.com/film.mp4",
        },
      ],
    });
    const [item] = parseJsonUpstream(json, source);
    expect(item.image).toBe("https://example.com/cover.jpg");
    expect(item.video).toBe("https://cdn.example.com/film.mp4");
  });
});
