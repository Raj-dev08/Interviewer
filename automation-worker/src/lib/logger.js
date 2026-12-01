const log = (step, message, data = null) => {
    const output = `[${step}] ${message}`;

    if (step.includes("ERROR")) {
        console.error(output, data ?? "");
        return;
    }

    console.log(output, data ?? "");
};

export default log;
