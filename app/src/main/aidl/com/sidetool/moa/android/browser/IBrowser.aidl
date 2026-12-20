package com.sidetool.moa.android.browser;

import android.os.ParcelFileDescriptor;

oneway interface IBrowser {
    void evaluate(in ParcelFileDescriptor channel);
}
