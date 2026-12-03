package com.llmserving.frontgateway;

import com.llmserving.common.ApiPaths;
import com.llmserving.common.TraceResponse;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * RequestTraceLog의 REST 입구: 운영자 화면(Web UI)이 요청별 구간 기록을 읽는다. 위임만 한다.
 */
@RestController
@RequiredArgsConstructor
public class TraceController {

    private final RequestTraceLog requestTraceLog;

    @GetMapping(ApiPaths.FrontGateway.TRACES)
    public List<TraceResponse> traces(@RequestParam(defaultValue = "0") long updatedAfter) {
        return requestTraceLog.since(updatedAfter);
    }
}
