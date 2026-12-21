package com.amit.ai;

import android.os.Bundle;

interface IShizukuShellService {
    Bundle execute(in String[] argv, long timeoutMs);
    void destroy();
}
