package com.llmserving.worker.adapter;

import com.llmserving.common.LeaseResponse;
import com.llmserving.common.RequestTiming;
import com.llmserving.worker.config.WorkerProperties;
import java.time.Clock;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Component;

/**
 * 구간 계측용 기술 보조 클래스 (EA에 없음, 업무 규칙 없음). pull로 받은 작업의 적재 시각과 받은 시각을 잠시 들고 있다가
 * 첫 토큰을 내보낼 때 RequestTiming으로 꺼낸다. LeaseRestAdapter가 적고 StreamPublisher가 읽는다.
 * 첫 토큰을 내지 못하고 끝난 요청의 기록이 쌓이지 않게 건수 상한을 둔다 (오래된 것부터 버린다).
 */
@Component
public class RequestTimings {

    private static final int MAX_ENTRIES = 20_000;

    private final Clock clock;
    private final String workerId;
    private final String engine;
    private final Map<String, long[]> pulled = Collections.synchronizedMap(new LinkedHashMap<>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, long[]> eldest) {
            return size() > MAX_ENTRIES;
        }
    });

    public RequestTimings(Clock clock, WorkerProperties properties, Environment environment) {
        this.clock = clock;
        this.workerId = properties.instanceId();
        this.engine = environment.acceptsProfiles(Profiles.of("real")) ? "real" : "mock";
    }

    /** pull 응답을 받은 시점에 적는다. 재시도로 같은 요청을 다시 받으면 새 값으로 바뀐다. */
    public void pulled(LeaseResponse lease) {
        pulled.put(lease.requestId(), new long[] {lease.enqueuedAt(), clock.millis()});
    }

    /** 첫 토큰을 내보낸 시점에 꺼낸다. pull 기록이 없으면 null. */
    public RequestTiming firstToken(String requestId) {
        long[] t = pulled.remove(requestId);
        if (t == null) {
            return null;
        }
        return new RequestTiming(requestId, workerId, engine, t[0], t[1], clock.millis());
    }
}
