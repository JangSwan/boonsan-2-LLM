package com.llmserving.common;

/**
 * 워커가 첫 토큰을 보낼 때 함께 알리는 요청 1건의 구간 시각 (worker StreamPublisher → front-gateway StreamController).
 * 업무 흐름에는 쓰지 않고, "요청이 어느 구간에서 시간을 썼는지"를 재는 데만 쓴다 (docs/design.md 5절 "구간 계측").
 *
 * @param requestId    요청 ID
 * @param workerId     처리한 워커 ID
 * @param engine       추론 엔진 종류 (mock / real). 시험이 실제 GPU로 돌았는지 화면에 보이기 위한 값
 * @param enqueuedAt   공용 큐에 적재된 시각 (epoch 밀리초, broker 시계)
 * @param pulledAt     워커가 pull 응답으로 작업을 받은 시각 (epoch 밀리초, worker 시계)
 * @param firstTokenAt 워커가 첫 토큰을 내보낸 시각 (epoch 밀리초, worker 시계)
 */
public record RequestTiming(
        String requestId,
        String workerId,
        String engine,
        long enqueuedAt,
        long pulledAt,
        long firstTokenAt) {
}
