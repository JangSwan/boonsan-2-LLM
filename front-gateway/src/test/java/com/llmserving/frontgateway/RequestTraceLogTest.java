package com.llmserving.frontgateway;

import static org.assertj.core.api.Assertions.assertThat;

import com.llmserving.common.RequestTiming;
import com.llmserving.common.TraceResponse;
import com.llmserving.frontgateway.config.FrontGatewayProperties;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class RequestTraceLogTest {

    private final AtomicLong now = new AtomicLong(1_000);
    private final Clock clock = new Clock() {
        @Override
        public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return Instant.ofEpochMilli(now.get());
        }
    };

    private RequestTraceLog log(int capacity) {
        return new RequestTraceLog(clock, new FrontGatewayProperties("front-gateway", List.of(), "", 0, 0, 0, 4, "v1",
                List.of(), 0, 0, 1.0, capacity));
    }

    @Test
    void 요청의_구간_시각을_순서대로_모은다() {
        RequestTraceLog log = log(10);

        log.received("r1", "v1", 300, 1_000);
        now.set(1_020);
        log.acked("r1", 7);
        now.set(4_000);
        log.timed(new RequestTiming("r1", "worker-1", "mock", 1_010, 3_500, 3_900));
        now.set(4_050);
        log.relayed("r1");
        now.set(6_000);
        log.completed("r1");

        TraceResponse t = log.since(0).get(0);
        assertThat(t.createdAt()).isEqualTo(1_000);
        assertThat(t.ackAt()).isEqualTo(1_020);
        assertThat(t.initialPosition()).isEqualTo(7);
        assertThat(t.enqueuedAt()).isEqualTo(1_010);
        assertThat(t.pulledAt()).isEqualTo(3_500);
        assertThat(t.firstTokenAt()).isEqualTo(3_900);
        assertThat(t.relayedAt()).isEqualTo(4_050);
        assertThat(t.doneAt()).isEqualTo(6_000);
        assertThat(t.workerId()).isEqualTo("worker-1");
        assertThat(t.failed()).isFalse();
    }

    @Test
    void 첫_토큰_전달_시각은_처음_한_번만_적는다() {
        RequestTraceLog log = log(10);
        log.received("r1", "v1", 300, 1_000);
        now.set(2_000);
        log.relayed("r1");
        now.set(9_000);
        log.relayed("r1");   // 재시도로 첫 토큰이 다시 와도 이용자가 본 첫 시각이 기준

        assertThat(log.since(0).get(0).relayedAt()).isEqualTo(2_000);
    }

    @Test
    void 조회한_뒤에_바뀐_기록만_다시_준다() {
        RequestTraceLog log = log(10);
        log.received("r1", "v1", 300, 1_000);
        log.received("r2", "v1", 300, 1_000);
        long cursor = log.since(0).stream().mapToLong(TraceResponse::updatedAt).max().orElseThrow();

        log.acked("r2", 1);   // 같은 밀리초 안의 변경도 빠지지 않아야 한다

        assertThat(log.since(cursor)).extracting(TraceResponse::requestId).containsExactly("r2");
    }

    @Test
    void 보관_상한을_넘으면_오래된_기록부터_버린다() {
        RequestTraceLog log = log(2);
        log.received("r1", "v1", 1, 1_000);
        log.received("r2", "v1", 1, 1_000);
        log.received("r3", "v1", 1, 1_000);

        assertThat(log.since(0)).extracting(TraceResponse::requestId).containsExactly("r2", "r3");
    }

    @Test
    void 실패한_요청은_실패로_표시한다() {
        RequestTraceLog log = log(10);
        log.received("r1", "v1", 1, 1_000);
        now.set(5_000);
        log.failed("r1");

        TraceResponse t = log.since(0).get(0);
        assertThat(t.failed()).isTrue();
        assertThat(t.doneAt()).isEqualTo(5_000);
    }
}
