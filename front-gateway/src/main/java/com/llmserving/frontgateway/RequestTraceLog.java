package com.llmserving.frontgateway;

import com.llmserving.common.RequestTiming;
import com.llmserving.common.TraceResponse;
import com.llmserving.frontgateway.config.FrontGatewayProperties;
import java.time.Clock;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * 구간 계측용 기술 보조 클래스 (EA에 없음, 업무 규칙 없음). 요청마다 접수, 적재 응답, 워커가 알린 시각, 첫 토큰 전달,
 * 종료 시각을 모아 두고 운영자 화면이 읽어 가게 한다. 요청 처리 흐름은 이 기록에 의존하지 않는다.
 * 최근 기록만 건수 상한까지 보관한다 (오래된 것부터 버린다).
 */
@Component
public class RequestTraceLog {

    private final Clock clock;
    private final int capacity;
    private final Map<String, Entry> entries = new LinkedHashMap<>();

    public RequestTraceLog(Clock clock, FrontGatewayProperties properties) {
        this.clock = clock;
        this.capacity = Math.max(1, properties.traceCapacity());
    }

    /** 질문 접수 (QuestionController.receive). */
    public synchronized void received(String requestId, String versionTag, int inputTokens, long createdAt) {
        Entry e = new Entry();
        e.requestId = requestId;
        e.versionTag = versionTag;
        e.inputTokens = inputTokens;
        e.createdAt = createdAt;
        e.updatedAt = clock.millis();
        entries.put(requestId, e);
        if (entries.size() > capacity) {
            Iterator<String> oldest = entries.keySet().iterator();
            oldest.next();
            oldest.remove();
        }
    }

    /** broker의 적재 응답을 받음: 순번을 안내할 수 있게 된 시점. */
    public synchronized void acked(String requestId, int position) {
        touch(requestId, e -> {
            e.ackAt = clock.millis();
            e.initialPosition = position;
        });
    }

    /** 워커가 첫 토큰과 함께 알린 시각. 재시도된 요청은 마지막 시도의 값으로 바뀐다. */
    public synchronized void timed(RequestTiming timing) {
        touch(timing.requestId(), e -> {
            e.enqueuedAt = timing.enqueuedAt();
            e.pulledAt = timing.pulledAt();
            e.firstTokenAt = timing.firstTokenAt();
            e.workerId = timing.workerId();
            e.engine = timing.engine();
        });
    }

    /** 첫 토큰을 이용자에게 전달함. 처음 한 번만 적는다 (재시도로 첫 토큰이 다시 와도 이용자가 본 첫 시각이 기준). */
    public synchronized void relayed(String requestId) {
        touch(requestId, e -> {
            if (e.relayedAt == 0) {
                e.relayedAt = clock.millis();
            }
        });
    }

    /** 답변이 끝남. */
    public synchronized void completed(String requestId) {
        touch(requestId, e -> e.doneAt = clock.millis());
    }

    /** 실패로 끝남. */
    public synchronized void failed(String requestId) {
        touch(requestId, e -> {
            e.doneAt = clock.millis();
            e.failed = true;
        });
    }

    /** updatedAfter 이후에 바뀐 기록 (접수 순). 0이면 보관 중인 전부. */
    public synchronized List<TraceResponse> since(long updatedAfter) {
        List<TraceResponse> out = new ArrayList<>();
        for (Entry e : entries.values()) {
            if (e.updatedAt > updatedAfter) {
                out.add(new TraceResponse(e.requestId, e.versionTag, e.inputTokens, e.createdAt, e.ackAt,
                        e.initialPosition, e.enqueuedAt, e.pulledAt, e.firstTokenAt, e.relayedAt, e.doneAt,
                        e.workerId, e.engine, e.failed, e.updatedAt));
            }
        }
        return out;
    }

    private void touch(String requestId, java.util.function.Consumer<Entry> change) {
        Entry e = entries.get(requestId);
        if (e == null) {
            return;
        }
        change.accept(e);
        // 같은 밀리초 안의 변경도 증분 조회에서 빠지지 않게 항상 앞으로만 간다
        e.updatedAt = Math.max(e.updatedAt + 1, clock.millis());
    }

    private static final class Entry {
        String requestId;
        String versionTag;
        int inputTokens;
        long createdAt;
        long ackAt;
        int initialPosition;
        long enqueuedAt;
        long pulledAt;
        long firstTokenAt;
        long relayedAt;
        long doneAt;
        String workerId;
        String engine;
        boolean failed;
        long updatedAt;
    }
}
